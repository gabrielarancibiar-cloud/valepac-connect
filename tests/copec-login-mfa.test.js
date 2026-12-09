import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";

// El endpoint importa Supabase solo para autorizar el handler HTTP.
// Probamos el flujo OAuth sin instalar ni ejecutar ese servicio externo.
const archivoLogin = await readFile(new URL("../api/copec/login.js", import.meta.url), "utf8");
const fuenteLogin = archivoLogin.replace(
  /^import \{ requireAdmin \} from "\.\.\/_lib\/supabaseAdmin\.js";\r?\n/m,
  ""
);
assert.notEqual(fuenteLogin, archivoLogin);
const { iniciarSesionCopec } = await import(
  "data:text/javascript;base64," + Buffer.from(fuenteLogin).toString("base64")
);

const anterior = {
  COPEC_USUARIO: process.env.COPEC_USUARIO,
  COPEC_PASSWORD: process.env.COPEC_PASSWORD,
  COPEC_MFA_RECOVERY_CODE: process.env.COPEC_MFA_RECOVERY_CODE,
  GMAIL_MFA_CLIENT_ID: process.env.GMAIL_MFA_CLIENT_ID,
  GMAIL_MFA_CLIENT_SECRET: process.env.GMAIL_MFA_CLIENT_SECRET,
  GMAIL_MFA_REFRESH_TOKEN: process.env.GMAIL_MFA_REFRESH_TOKEN,
};
const fetchOriginal = globalThis.fetch;

after(() => {
  globalThis.fetch = fetchOriginal;
  for (const [clave, valor] of Object.entries(anterior)) {
    if (valor === undefined) delete process.env[clave];
    else process.env[clave] = valor;
  }
});

function prepararFlujo({ codigo, rechazo = false, gmail = false, loginNoValido = false } = {}) {
  process.env.COPEC_USUARIO = "usuario@example.test";
  process.env.COPEC_PASSWORD = "password-de-prueba";
  if (codigo === undefined) delete process.env.COPEC_MFA_RECOVERY_CODE;
  else process.env.COPEC_MFA_RECOVERY_CODE = codigo;
  for (const nombre of ["GMAIL_MFA_CLIENT_ID", "GMAIL_MFA_CLIENT_SECRET", "GMAIL_MFA_REFRESH_TOKEN"]) {
    if (gmail) process.env[nombre] = "prueba-" + nombre;
    else delete process.env[nombre];
  }

  let state;
  const solicitudes = [];
  globalThis.fetch = async (url, opciones = {}) => {
    const destino = new URL(url);
    solicitudes.push({ destino, opciones });
    if (destino.hostname === "oauth2.googleapis.com") {
      return Response.json({ access_token: "gmail-access-test" });
    }
    if (destino.hostname === "gmail.googleapis.com" && destino.pathname.endsWith("/messages")) {
      return Response.json({ messages: [{ id: "anterior" }, { id: "nuevo" }] });
    }
    if (destino.hostname === "gmail.googleapis.com" && destino.pathname.includes("/messages/")) {
      return Response.json({
        internalDate: destino.pathname.endsWith("/anterior")
          ? String(Date.now() - 60_000) : String(Date.now() + 1000),
        payload: {
          headers: [
            { name: "From", value: "Copec <noresponder-idp@copec.cl>" },
            { name: "Subject", value: "Código de verificación de seguridad – Copec" },
          ],
          mimeType: "multipart/alternative",
          parts: [{ mimeType: "text/plain", body: {
            data: Buffer.from("Tu código: 123456").toString("base64url"),
          } }],
        },
      });
    }
    if (destino.pathname === "/oauth2/authorize" && opciones.method === "GET") {
      state = destino.searchParams.get("state");
      return new Response(
        '<form action="/oauth2/authorize"><input name="csrf" value="abc"></form>',
        { status: 200 }
      );
    }
    if (destino.pathname === "/oauth2/authorize" && opciones.method === "POST") {
      if (loginNoValido) {
        return new Response(
          '<link href="/css/two-factor.css"><form action="/oauth2/authorize">' +
            '<input name="loginId"><input name="password"></form>',
          { status: 200 }
        );
      }
      return new Response(null, {
        status: 302,
        headers: { Location: "/oauth2/two-factor" },
      });
    }
    if (destino.pathname === "/oauth2/two-factor" && opciones.method === "GET") {
      return new Response(
        '<form action="/oauth2/two-factor" method="post">' +
          '<input type="hidden" name="twoFactorId" value="factor-123">' +
          '<input type="text" name="code">' +
        "</form>",
        { status: 200 }
      );
    }
    if (destino.pathname === "/oauth2/two-factor" && opciones.method === "POST") {
      if (rechazo) {
        return new Response(
          '<form action="/oauth2/two-factor"><input name="code"></form>',
          { status: 200 }
        );
      }
      return new Response(null, {
        status: 302,
        headers: {
          Location:
            "https://portalconcesionarios.copec.cl/auth/callback" +
            "?code=codigo-oauth&state=" + encodeURIComponent(state),
        },
      });
    }
    if (destino.pathname === "/oauth2/token") {
      return Response.json({
        access_token: "token-de-prueba",
        token_type: "Bearer",
        expires_in: 300,
      });
    }
    throw new Error("Solicitud inesperada: " + destino.pathname);
  };
  return solicitudes;
}

test("completa el desafío MFA y conserva el intercambio OAuth con PKCE", async () => {
  const solicitudes = prepararFlujo({ codigo: "ABC12-DE345" });
  const sesion = await iniciarSesionCopec();
  assert.equal(sesion.accessToken, "token-de-prueba");

  const mfa = solicitudes.find(
    ({ destino, opciones }) =>
      destino.pathname === "/oauth2/two-factor" && opciones.method === "POST"
  );
  const datosMfa = new URLSearchParams(mfa.opciones.body);
  assert.equal(datosMfa.get("code"), "ABC12-DE345");
  assert.equal(datosMfa.get("twoFactorId"), "factor-123");
  assert.equal(mfa.opciones.headers.get("Referer"), "https://copec-sa.fusionauth.io/oauth2/two-factor");

  const token = solicitudes.find(({ destino }) => destino.pathname === "/oauth2/token");
  const datosToken = new URLSearchParams(token.opciones.body);
  assert.equal(datosToken.get("code"), "codigo-oauth");
  assert.ok(datosToken.get("code_verifier"));
  assert.equal(datosToken.get("grant_type"), "authorization_code");
});

test("si falta configurar MFA, no envía el formulario", async () => {
  const solicitudes = prepararFlujo();
  await assert.rejects(iniciarSesionCopec(), /Configura Gmail OAuth/);
  assert.equal(
    solicitudes.filter(({ destino, opciones }) =>
      destino.pathname === "/oauth2/two-factor" && opciones.method === "POST"
    ).length,
    0
  );
});

test("un login sin formulario MFA no sugiere gastar un código de recuperación", async () => {
  prepararFlujo({ loginNoValido: true, gmail: true });
  await assert.rejects(iniciarSesionCopec(), (error) => {
    assert.match(error.message, /COPEC_USUARIO y COPEC_PASSWORD/);
    assert.doesNotMatch(error.message, /RECOVERY_CODE/);
    return true;
  });
});

test("rechaza el formato antiguo de cuatro más cuatro antes de enviar", async () => {
  const solicitudes = prepararFlujo({ codigo: "ABCD-EFGH" });
  await assert.rejects(iniciarSesionCopec(), /cinco caracteres/);
  assert.equal(
    solicitudes.filter(({ destino, opciones }) =>
      destino.pathname === "/oauth2/two-factor" && opciones.method === "POST"
    ).length,
    0
  );
});

test("si el código fue rechazado, no vuelve a intentarlo", async () => {
  const solicitudes = prepararFlujo({ codigo: "ABC12-DE345", rechazo: true });
  await assert.rejects(iniciarSesionCopec(), /rechazó el código MFA/);
  assert.equal(
    solicitudes.filter(({ destino, opciones }) =>
      destino.pathname === "/oauth2/two-factor" && opciones.method === "POST"
    ).length,
    1
  );
});

test("lee solo el correo nuevo de Copec y envía el código sin gastar el respaldo", async () => {
  const solicitudes = prepararFlujo({ codigo: "ABC12-DE345", gmail: true });
  await iniciarSesionCopec();
  const gmail = solicitudes.find(({ destino }) => destino.hostname === "gmail.googleapis.com");
  assert.match(gmail.destino.searchParams.get("q"), /noresponder-idp@copec\.cl/);
  const mfa = solicitudes.find(({ destino, opciones }) =>
    destino.pathname === "/oauth2/two-factor" && opciones.method === "POST"
  );
  assert.equal(new URLSearchParams(mfa.opciones.body).get("code"), "123456");
  assert.ok(solicitudes.some(({ destino }) => destino.pathname.endsWith("/messages/anterior")));
  assert.ok(solicitudes.some(({ destino }) => destino.pathname.endsWith("/messages/nuevo")));
});
