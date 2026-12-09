# Acceso MFA al Portal Concesionarios

El endpoint `api/copec/login.js` conserva el login con usuario, contraseña y OAuth con PKCE. Cuando FusionAuth pide el segundo factor, consulta el correo nuevo de Copec mediante Gmail OAuth de solo lectura. El código de recuperación queda disponible únicamente como respaldo cuando Gmail no está configurado.

## Autorizar el Gmail de la estación

1. En Google Cloud, selecciona el proyecto de la estación y habilita **Gmail API**.
2. Configura Google Auth Platform con nombre `Valepac Connect MFA`, público **Externo**, correo de asistencia y contacto `estacion40098@gmail.com`. Solicita solamente `https://www.googleapis.com/auth/gmail.readonly`.
3. Crea un cliente OAuth de **Aplicación de escritorio** y descarga su JSON fuera del repositorio.
4. Ejecuta `node scripts/autorizar-gmail.mjs RUTA_AL_JSON_DESCARGADO` desde la raíz del proyecto. Abre el enlace que muestra y autoriza `estacion40098@gmail.com`. El programa recibe el retorno en `127.0.0.1` y guarda las tres variables en `../gmail-mfa-secrets.local.json`, fuera del repositorio. No compartas ese archivo ni lo subas a GitHub.
5. En Vercel, registra como secretos de **Production** los valores `GMAIL_MFA_CLIENT_ID`, `GMAIL_MFA_CLIENT_SECRET` y `GMAIL_MFA_REFRESH_TOKEN`. Luego despliega el código actualizado.

El alcance `gmail.readonly` permite leer el buzón completo a nivel de permiso. El código limita sus consultas al remitente `noresponder-idp@copec.cl`, asunto `Código de verificación de seguridad` y mensajes recibidos después de comenzar el login. Espera como máximo 25 segundos; si Gmail no responde o el código falla, no gasta un código de recuperación automáticamente. Nunca muestra el código ni el token en la respuesta de la API.

**Estado OAuth:** Google invalida en siete días los refresh tokens de aplicaciones externas en modo **Prueba** que usan Gmail. Antes del uso continuo, cambia el estado de publicación a **Producción** y revisa los requisitos de verificación para el alcance restringido. La autorización de ChatGPT a Gmail no se transfiere a Vercel; este cliente OAuth requiere consentimiento propio.

## Configuración en Vercel

1. En el proyecto `valepac-connect` de Vercel, abre **Settings → Environment Variables**.
2. Importa `GMAIL_MFA_CLIENT_ID`, `GMAIL_MFA_CLIENT_SECRET` y `GMAIL_MFA_REFRESH_TOKEN` como **Secret** para **Production** desde el archivo local generado por el autorizador. El archivo contiene acceso de solo lectura al buzón de la estación: mantenlo fuera de GitHub.
3. Despliega el código actualizado para que la función use las nuevas variables.
4. Ejecuta el login autorizado y comprueba que se obtiene el token. Si la app OAuth sigue en modo **Prueba**, vuelve a autorizar antes de siete días o cambia su estado de publicación y renueva el token para uso continuo.

Como respaldo manual opcional, `COPEC_MFA_RECOVERY_CODE` acepta un código de recuperación sin usar en formato `XXXXX-XXXXX`. Solo se consulta cuando Gmail no está configurado. Después de usarlo, sustitúyelo por otro y vuelve a desplegar.

No pongas el valor en este archivo, en el repositorio ni en una variable `VITE_`; esta última quedaría expuesta al navegador.

## Límite importante

Un código de recuperación de FusionAuth sirve **una sola vez**. Guardarlo como un secreto fijo no permite automatizar inicios de sesión indefinidamente. La integración de Gmail evita consumirlos en cada login.

El segundo HAR aportado muestra el formulario real y dos POST a `/oauth2/two-factor`: el primero fue rechazado y el segundo avanzó al código de autorización OAuth. Se confirmó el formato `XXXXX-XXXXX` y los campos ocultos que el login preserva al enviar el formulario. La prueba local simula ese mismo orden, pero no ejecuta el login real en producción.

Prueba local del flujo simulado, incluido un correo anterior que debe ignorarse: `node --test tests/copec-login-mfa.test.js`.
