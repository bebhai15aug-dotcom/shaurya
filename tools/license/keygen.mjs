#!/usr/bin/env node
// Shaurya license key tool. Keep private-key.pem secret; it is not shipped
// inside the app. Only the matching public key is embedded in the binary.
//
//   node tools/license/keygen.mjs init
//   node tools/license/keygen.mjs issue --name "Client Name" --email "a@b.com" --plan "Personal" [--days 365] [--id SHRY-XXXX-XXXX]
//   node tools/license/keygen.mjs verify "<license key>"
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const privatePath = path.join(here, "private-key.pem");
const publicPath = path.join(here, "public-key.txt");

function b64url(buffer) {
  return Buffer.from(buffer).toString("base64url");
}

function args() {
  const out = {};
  const list = process.argv.slice(3);
  for (let index = 0; index < list.length; index += 1) {
    if (list[index].startsWith("--")) {
      out[list[index].slice(2)] = list[index + 1];
      index += 1;
    }
  }
  return out;
}

const command = process.argv[2];

if (command === "init") {
  if (fs.existsSync(privatePath)) {
    console.error("private-key.pem already exists. Delete it first to make a new key.");
    process.exit(1);
  }
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  fs.writeFileSync(privatePath, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  fs.writeFileSync(publicPath, `${raw.toString("hex")}\n`);
  console.log("private-key.pem created");
  console.log("public key (hex):", raw.toString("hex"));
  console.log("public key (base64url):", b64url(raw));
} else if (command === "issue") {
  const options = args();
  if (!options.name) {
    console.error("--name is required");
    process.exit(1);
  }
  if (!fs.existsSync(privatePath)) {
    console.error("Run `node tools/license/keygen.mjs init` first.");
    process.exit(1);
  }
  const today = new Date();
  const issued = today.toISOString().slice(0, 10);
  let expires = null;
  if (options.days && Number(options.days) > 0) {
    const end = new Date(today.getTime() + Number(options.days) * 86400000);
    expires = end.toISOString().slice(0, 10);
  }
  const id =
    options.id?.toUpperCase() ||
    `SHRY-${crypto.randomBytes(4).toString("hex").toUpperCase().match(/.{2}/g).join("-")}`;
  const payload = {
    v: 1,
    id,
    name: options.name.trim(),
    email: (options.email || "").trim(),
    plan: (options.plan || "Personal").trim(),
    issued,
    expires,
  };
  const body = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
  const key = crypto.createPrivateKey(fs.readFileSync(privatePath, "utf8"));
  const signature = crypto.sign(null, Buffer.from(body, "utf8"), key);
  console.log(`SHRY1.${body}.${b64url(signature)}`);
} else if (command === "verify") {
  const keyText = process.argv[3] || "";
  const parts = keyText.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "SHRY1") {
    console.error("Bad key format.");
    process.exit(1);
  }
  const raw = Buffer.from(fs.readFileSync(publicPath, "utf8").trim(), "hex");
  const publicKey = crypto.createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: b64url(raw) },
    format: "jwk",
  });
  const ok = crypto.verify(
    null,
    Buffer.from(parts[1], "utf8"),
    publicKey,
    Buffer.from(parts[2], "base64url"),
  );
  console.log("signature:", ok ? "valid" : "INVALID");
  if (ok) console.log(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
  process.exit(ok ? 0 : 1);
} else {
  console.error("Usage: keygen.mjs init | issue --name ... [--email ...] [--plan ...] [--days N] | verify <key>");
  process.exit(1);
}
