# LINA (لينا) — وكيلة ذكية على واتساب

من تطوير **Simo Black**.

وكيل AI كيخدم فواتساب: دماغ Gemini، ذاكرة دائمة، وأدوات (بحث، ملفات، تصاور، صوت، تذكيرات).

## كيفاش كيخدم
- **القناة:** واتساب (Baileys، linked device بالpairing code).
- **الدماغ:** Google Gemini (function calling).
- **الذاكرة:** ملفات JSON فـrepo خاص (`nova-agent-data`) — كتصمد بين الruns.
- **الاستضافة:** GitHub Actions (كل 6 سويعات، run جديد كيكمل بلاصة اللي قبل).

## التشغيل
1. زيد secrets فـSettings → Secrets: `GEMINI_API_KEY`, `DATA_TOKEN`, `OWNER_NUMBER`.
2. Actions → nova → Run workflow، وحط `pair` = رقم واتساب (بلا +) باش يخرج pairing code فاللوج.

## الأدوات
`web_search`, `fetch_url`, `remember`, `generate_image`, `speak`, `make_file` (pdf/docx/pptx/xlsx), `make_video`, `remind`, `list_reminders`, `cancel_reminder`, `add_task`, `finish_task`.

## ملاحظات
- البوت كيجاوب غير الرسائل اللي كتبدا بـ`.` فواتساب.
- ما كاين حتى مفتاح فالrepo: كلشي من GitHub Secrets.
