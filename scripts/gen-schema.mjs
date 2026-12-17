// يولّد src/lib/db/schema.ts من schema.sql ليُضمَّن في ناتج البناء
import { readFileSync, writeFileSync } from "node:fs";
const sql = readFileSync("src/lib/db/schema.sql", "utf8");
writeFileSync(
  "src/lib/db/schema.ts",
  "// ملف مولَّد من schema.sql بواسطة scripts/gen-schema.mjs — لا تعدّله يدوياً\nexport const SCHEMA_SQL = " + JSON.stringify(sql) + ";\n",
);
console.log("✓ schema.ts generated");
