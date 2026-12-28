require("dotenv").config();
const express = require("express");
const session = require("express-session");
const { google } = require("googleapis");

const app = express();
const PORT = process.env.PORT || 3000;
const SCOPES = [
  "https://www.googleapis.com/auth/drive",
  "openid",
  "email",
  "profile"
];

app.use(express.json({ limit: "1mb" }));
app.use(session({
  secret: process.env.SESSION_SECRET || "development-only-change-this",
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" }
}));
app.use(express.static("public"));

function clientFor(token) {
  const client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );
  if (token) client.setCredentials(token);
  return client;
}
function requireAccounts(req, res, next) {
  if (!req.session.source || !req.session.destination) {
    return res.status(401).json({ error: "Conectá primero las dos cuentas de Google." });
  }
  next();
}
function authUrl(req, account) {
  const client = clientFor();
  const state = `${account}:${Math.random().toString(36).slice(2)}`;
  req.session.oauthState = state;
  return client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: SCOPES,
    state
  });
}

app.get("/api/status", (req, res) => {
  res.json({
    source: Boolean(req.session.source),
    destination: Boolean(req.session.destination)
  });
});
app.get("/auth/:account", (req, res) => {
  const account = req.params.account;
  if (!["source", "destination"].includes(account)) return res.sendStatus(404);
  res.redirect(authUrl(req, account));
});
app.get("/oauth2callback", async (req, res) => {
  try {
    const { code, state } = req.query;
    if (!code || !state || state !== req.session.oauthState) {
      return res.status(400).send("No se pudo validar el inicio de sesión. Volvé a la aplicación.");
    }
    const account = String(state).split(":")[0];
    if (!["source", "destination"].includes(account)) return res.status(400).send("Cuenta no válida.");
    const client = clientFor();
    const { tokens } = await client.getToken(String(code));
    req.session[account] = tokens;
    delete req.session.oauthState;
    res.redirect("/");
  } catch (err) {
    console.error(err);
    res.status(500).send("No se pudo conectar con Google. Revisá la configuración e intentá nuevamente.");
  }
});
app.get("/api/files", requireAccounts, async (req, res) => {
  try {
    const drive = google.drive({ version: "v3", auth: clientFor(req.session.source) });
    const q = req.query.parent
      ? `'${String(req.query.parent).replace(/'/g, "\\'")}' in parents and trashed=false`
      : "'root' in parents and trashed=false";
    const result = await drive.files.list({
      q,
      pageSize: 100,
      orderBy: "folder,name",
      fields: "files(id,name,mimeType,size,modifiedTime)"
    });
    res.json(result.data.files || []);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "No se pudieron listar los archivos de la cuenta de origen." });
  }
});
async function copyItem(sourceDrive, destDrive, item, parentId, counters) {
  if (item.mimeType === "application/vnd.google-apps.shortcut") {
    counters.skipped++;
    return;
  }
  if (item.mimeType === "application/vnd.google-apps.folder") {
    const children = await sourceDrive.files.list({
      q: `'${item.id}' in parents and trashed=false`,
      pageSize: 1000,
      fields: "files(id,name,mimeType,size)"
    });
    const existing = await destDrive.files.list({
      q: `'${parentId}' in parents and name='${item.name.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
      pageSize: 1,
      fields: "files(id)"
    });
    let newParent = existing.data.files?.[0]?.id;
    if (!newParent) {
      const made = await destDrive.files.create({
        requestBody: { name: item.name, mimeType: "application/vnd.google-apps.folder", parents: [parentId] },
        fields: "id"
      });
      newParent = made.data.id;
      counters.folders++;
    } else counters.duplicates++;
    for (const child of (children.data.files || [])) {
      await copyItem(sourceDrive, destDrive, child, newParent, counters);
    }
    return;
  }
  const dupe = await destDrive.files.list({
    q: `'${parentId}' in parents and name='${item.name.replace(/'/g, "\\'")}' and mimeType='${item.mimeType}' and trashed=false`,
    pageSize: 1,
    fields: "files(id)"
  });
  if (dupe.data.files?.length) {
    counters.duplicates++;
    return;
  }
  const metadata = { name: item.name, parents: [parentId] };
  if (item.mimeType.startsWith("application/vnd.google-apps.")) {
    const exportMap = {
      "application/vnd.google-apps.document": ["application/pdf", ".pdf"],
      "application/vnd.google-apps.spreadsheet": ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx"],
      "application/vnd.google-apps.presentation": ["application/vnd.openxmlformats-officedocument.presentationml.presentation", ".pptx"]
    };
    const exp = exportMap[item.mimeType];
    if (!exp) { counters.skipped++; return; }
    const exported = await sourceDrive.files.export({ fileId: item.id, mimeType: exp[0] }, { responseType: "stream" });
    metadata.name = item.name + exp[1];
    await destDrive.files.create({ requestBody: metadata, media: { mimeType: exp[0], body: exported.data }, fields: "id" });
  } else {
    const downloaded = await sourceDrive.files.get({ fileId: item.id, alt: "media" }, { responseType: "stream" });
    await destDrive.files.create({
      requestBody: metadata,
      media: { mimeType: item.mimeType || "application/octet-stream", body: downloaded.data },
      fields: "id"
    });
  }
  counters.files++;
}
app.post("/api/copy", requireAccounts, async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (!ids.length) return res.status(400).json({ error: "Seleccioná al menos un archivo o carpeta." });
    const sourceDrive = google.drive({ version: "v3", auth: clientFor(req.session.source) });
    const destDrive = google.drive({ version: "v3", auth: clientFor(req.session.destination) });
    const destRoot = await destDrive.files.get({ fileId: "root", fields: "id" });
    const counters = { files: 0, folders: 0, duplicates: 0, skipped: 0 };
    for (const id of ids) {
      const item = await sourceDrive.files.get({ fileId: id, fields: "id,name,mimeType,size" });
      await copyItem(sourceDrive, destDrive, item.data, destRoot.data.id, counters);
    }
    res.json({ ok: true, ...counters });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "La copia no pudo completarse. Revisá el acceso a ambas cuentas e intentá nuevamente." });
  }
});
app.listen(PORT, () => console.log(`Drive Copier escuchando en puerto ${PORT}`));