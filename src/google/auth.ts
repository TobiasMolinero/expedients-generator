
import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { google } from "googleapis";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CREDENTIALS_PATH = path.resolve(
  __dirname,
  "../../credentials/credentials.json",
);

const TOKEN_PATH = path.resolve(
  __dirname,
  "../../credentials/token.json",
);

const SCOPES = [
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/documents",
];

export async function getGoogleAuth() {
  // 1. Siempre cargamos las credenciales de la aplicación.
  const credentialsFile = await fs.readFile(
    CREDENTIALS_PATH,
    "utf-8",
  );

  const credentials = JSON.parse(credentialsFile);
  const { client_id, client_secret } = credentials.installed;

  // 2. Creamos el cliente OAuth con sus credenciales.
  const auth = new google.auth.OAuth2(
    client_id,
    client_secret,
  );

  // 3. Si ya existe un token, lo reutilizamos.
    let tokenCredentials: Record<string, unknown> | undefined;

  try {
    const tokenFile = await fs.readFile(TOKEN_PATH, "utf-8");
    tokenCredentials = JSON.parse(tokenFile);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    ) {
      throw error;
    }
  }

  if (tokenCredentials) {
    auth.setCredentials(tokenCredentials);

    try {
      // Comprueba si el token sirve o necesita renovarse.
      await auth.getAccessToken();
      return auth;
    } catch (error) {
      const isInvalidGrant =
        typeof error === "object" &&
        error !== null &&
        "response" in error &&
        typeof error.response === "object" &&
        error.response !== null &&
        "data" in error.response &&
        typeof error.response.data === "object" &&
        error.response.data !== null &&
        "error" in error.response.data &&
        error.response.data.error === "invalid_grant";

      if (!isInvalidGrant) {
        throw error;
      }

      console.warn(
        "El token fue revocado o expiró. Se necesita autorizar nuevamente.",
      );

      await fs.rm(TOKEN_PATH, { force: true });
    }
  }

  // 4. Si no hay token, iniciamos el flujo OAuth.
  const server = http.createServer();

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);

    server.listen(0, "localhost", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address();

  if (!address || typeof address === "string") {
    server.close();
    throw new Error(
      "No se pudo obtener el puerto del servidor OAuth.",
    );
  }

  const redirectUri = `http://localhost:${address.port}`;

  // 5. Este cliente incluye también la URI de redirección.
  // No modificamos la propiedad privada redirectUri.
  const oauthAuth = new google.auth.OAuth2(
    client_id,
    client_secret,
    redirectUri,
  );

  const authUrl = oauthAuth.generateAuthUrl({
    access_type: "offline",
    scope: SCOPES,
    prompt: "consent",
  });

  console.log("\nAbriendo navegador para autenticar Google...");
  console.log("\nURL de autenticación:");
  console.log(authUrl);

  const { exec } = await import("node:child_process");

  exec(`start "" "${authUrl}"`);

  try {
    const code = await new Promise<string>((resolve, reject) => {
      server.on("request", (req, res) => {
        try {
          if (!req.url) {
            res.end("URL inválida.");
            reject(new Error("URL OAuth inválida."));
            return;
          }

          const url = new URL(req.url, redirectUri);

          const error = url.searchParams.get("error");

          if (error) {
            res.end("Autorización rechazada.");
            reject(new Error(`Google OAuth error: ${error}`));
            return;
          }

          const code = url.searchParams.get("code");

          if (!code) {
            res.end(
              "No se recibió el código de autorización.",
            );
            reject(
              new Error(
                "Google no devolvió un código de autorización.",
              ),
            );
            return;
          }

          res.end(
            "Autenticación completada. Puedes cerrar esta ventana.",
          );

          resolve(code);
        } catch (error) {
          reject(error);
        }
      });
    });

    // 6. Intercambiamos el código por los tokens.
    const { tokens } = await oauthAuth.getToken(code);

    oauthAuth.setCredentials(tokens);

    await fs.writeFile(
      TOKEN_PATH,
      JSON.stringify(tokens, null, 2),
    );

    return oauthAuth;
  } finally {
    server.close();
  }
}
