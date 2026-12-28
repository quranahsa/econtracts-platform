# بناء منصة العقود للنشر على CranL (Build Type: Dockerfile، Port: 3000)
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts ./scripts
RUN npm ci

FROM node:22-alpine AS builder
WORKDIR /app
# كل الإعدادات تُقرأ وقت التشغيل (DATABASE_URL, S3_*, SESSION_SECRET) ولا يلزم شيء وقت البناء
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN cp node_modules/pdfjs-dist/build/pdf.worker.min.mjs public/ && npm run build

FROM node:22-alpine AS runner
WORKDIR /app
# KEEP_ALIVE_TIMEOUT أطول من مهلة الـ proxy أمام التطبيق، لتجنّب قطع الاتصالات (connection reset) تحت الضغط
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 KEEP_ALIVE_TIMEOUT=65000
# pg_dump للنسخ الاحتياطي اليومي لقاعدة البيانات
RUN apk add --no-cache postgresql-client && addgroup -S nodejs && adduser -S nextjs -G nodejs
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
USER nextjs
EXPOSE 3000
# فحص صحة الخادم (CranL/Docker يعيد تشغيله تلقائياً إن توقف عن الاستجابة)
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/api/health?live=1" >/dev/null || exit 1
CMD ["node", "server.js"]
