// تشغيل المنصة في الإنتاج: يستخدم ناتج standalone إن وُجد (Dockerfile أو Railpack)، وإلا next start
import { cpSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";

const sa = ".next/standalone";
process.env.HOSTNAME = process.env.HOSTNAME && process.env.HOSTNAME !== "localhost" ? process.env.HOSTNAME : "0.0.0.0";
process.env.PORT = process.env.PORT || "3000";

let cmd, args;
if (existsSync(`${sa}/server.js`)) {
  // ملفات الواجهة الثابتة لا تُنسخ تلقائياً إلى standalone
  if (existsSync("public")) cpSync("public", `${sa}/public`, { recursive: true });
  if (existsSync(".next/static")) cpSync(".next/static", `${sa}/.next/static`, { recursive: true });
  cmd = process.execPath;
  args = [`${sa}/server.js`];
} else if (existsSync("server.js")) {
  cmd = process.execPath;
  args = ["server.js"];
} else {
  cmd = process.execPath;
  args = ["node_modules/next/dist/bin/next", "start", "-H", process.env.HOSTNAME, "-p", process.env.PORT];
}
console.log(`[start] ${args.join(" ")} on ${process.env.HOSTNAME}:${process.env.PORT}`);
const child = spawn(cmd, args, { stdio: "inherit", env: process.env });
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 1));
