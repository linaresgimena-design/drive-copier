# Drive Copier

Prototipo web para copiar archivos y carpetas desde una cuenta de Google Drive a otra.

## Importante antes de publicarlo

Este proyecto es una base de prueba, no una versión endurecida para producción. Usa sesiones en memoria y requiere mejoras de seguridad, persistencia, límites de tamaño y manejo de tareas largas antes de usarlo con información importante. No almacena contraseñas de Google; usa OAuth.

## Requisitos

- Node.js 20 o superior.
- Proyecto de Google Cloud con Google Drive API habilitada.
- Credenciales OAuth de tipo aplicación web.

## Configuración local

1. Copiá `.env.example` a `.env`.
2. Completá las variables de Google OAuth.
3. En Google Cloud, agregá como URI de redirección autorizada el valor exacto de `GOOGLE_REDIRECT_URI`.
4. Ejecutá `npm install` y `npm start`.
5. Abrí `http://localhost:3000`.

## Alcance y limitaciones

- Los originales no se borran ni modifican.
- Copia archivos y carpetas con subcarpetas.
- Omite accesos directos y formatos especiales no contemplados.
- Google Docs, Sheets y Slides se exportan a PDF, XLSX y PPTX, respectivamente.
- No copia permisos, comentarios, historial de versiones ni propiedad.
- La detección de duplicados se basa en nombre y tipo MIME dentro de la carpeta destino.
- El selector inicial muestra elementos de la carpeta principal; no es todavía un explorador completo de carpetas.
- Las sesiones se guardan en memoria y se pierden al reiniciar el servidor.

No publiques secretos en GitHub. El archivo `.env` está excluido mediante `.gitignore`.
