# لوحة بيكسل السعودية

لوحة بكسل جماعية مباشرة (160×120) بالعربية. الزوار يرسمون مع بعض لايف، ويفزعون لمدينتهم أو منطقتهم، ويشاركون لقطة اللوحة على X.

## التشغيل محليًا

```bash
npm install
npm start
```

الخادم يستمع على `0.0.0.0` والمنفذ `PORT` أو `3000`.

- الصفحة: http://localhost:3000
- الصحة: http://localhost:3000/health
- حالة اللوحة: http://localhost:3000/api/state
- WebSocket: `/ws`

## المتغيرات

| المتغير | الافتراضي | المعنى |
| --- | --- | --- |
| `PORT` | `3000` | منفذ الخادم |
| `COOLDOWN_MS` | `3000` | المهلة بين كل بيكسلين لنفس الجلسة |
| `DATA_DIR` | `./data` | مجلد حفظ `state.json` |
| `ADMIN_KEY` | غير معيّن | إذا لم يُعيَّن، `POST /api/admin/reset` معطّل |

إعادة اللوحة للرسمة الافتتاحية:

```bash
curl -X POST -H "x-admin-key: $ADMIN_KEY" http://localhost:3000/api/admin/reset
```

## النشر على Render

1. ارفع هذا المجلد إلى مستودع GitHub.
2. في Render اختر **New > Blueprint** وحدد المستودع، أو أنشئ **Web Service** يدويًا:
   - Runtime: Node
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Health Check Path: `/health`
3. ملف `render.yaml` يضبط الخدمة والمتغيرات.

ملاحظة: قرص Render المجاني مؤقت. الحفظ على القرص يبقى بين إعادات التشغيل داخل نفس النسخة، لكن النشر الجديد أو إعادة إنشاء الخدمة يمسح `data/` ما لم تربط Persistent Disk وتوجّه `DATA_DIR` إلى مسار القرص.

## التحقق

```bash
npm test
```

يشغّل `scripts/verify.js` خادمًا مؤقتًا ويفحص الصحة، المزامنة، بث البكسل بين عميلين، المهلة، واستمرار الحالة بعد إعادة التشغيل.
