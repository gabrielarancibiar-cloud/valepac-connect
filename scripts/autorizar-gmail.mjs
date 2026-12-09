import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";

const archivoCliente = process.argv[2];
if (!archivoCliente) {
  throw new Error("Uso: node scripts/autorizar-gmail.mjs RUTA_CLIENTE_OAUTH_DESCARGADO.json");
}
const { installed } = JSON.parse(await readFile(archivoCliente, "utf8"));
if (!installed?.client_id || !installed?.client_secret) {
  throw new Error("Se necesita un cliente OAuth de tipo Aplicación de escritorio.");
}

const estado = randomBytes(24).toString("base64url");
const verifier = randomBytes(48).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const destino = resolve(process.cwd(), "..", "gmail-mfa-secrets.local.json");

const servidor = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname !== "/oauth/callback") {
    res.writeHead(404).end("No encontrado");
    return;
  }
  if (url.searchParams.get("state") !== estado || !url.searchParams.get("code")) {
    res.writeHead(400).end("La autorización no se completó.");
    servidor.close();
    return;
  }

  try {
    const respuesta = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: url.searchParams.get("code"),
        client_id: installed.client_id,
        client_secret: installed.client_secret,
        code_verifier: verifier,
        grant_type: "authorization_code",
        redirect_uri: `http://127.0.0.1:${servidor.address().port}/oauth/callback`,
      }).toString(),
    });
    const datos = await respuesta.json();
    if (!respuesta.ok || !datos.refresh_token) {
      throw new Error("Google no entregó un token de renovación. Revisa el consentimiento y vuelve a autorizar.");
    }
    await writeFile(destino, JSON.stringify({
      GMAIL_MFA_CLIENT_ID: installed.client_id,
      GMAIL_MFA_CLIENT_SECRET: installed.client_secret,
      GMAIL_MFA_REFRESH_TOKEN: datos.refresh_token,
    }, null, 2), { mode: 0o600, flag: "wx" });
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Gmail autorizado. Puedes volver a Valepac Connect.");
    console.log(`Credenciales guardadas fuera del repositorio: ${destino}`);
  } catch (error) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(error.message);
    console.error("No se guardó ninguna credencial:", error.message);
  } finally {
    servidor.close();
  }
});

servidor.listen(0, "127.0.0.1", () => {
  const redirectUri = `http://127.0.0.1:${servidor.address().port}/oauth/callback`;
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  for (const [clave, valor] of Object.entries({
    client_id: installed.client_id,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/gmail.readonly",
    access_type: "offline",
    prompt: "consent",
    state: estado,
    code_challenge: challenge,
    code_challenge_method: "S256",
    login_hint: "estacion40098@gmail.com",
  })) url.searchParams.set(clave, valor);
  console.log("Abre este enlace en el navegador para autorizar Gmail:");
  console.log(url.toString());
});
