/* Explicit, non-mutating navigation only. IDs belong to IDMan.exe 6.43.20.2.
 * Nothing read from a catalog can become a command, URL, file name or module.
 * An entry point maps a workflow, never an assertion of behavioral equivalence.
 */
const rows = {};
function add(ids, kind, target, fa, en) {
  for (const id of ids) {
    if (Object.hasOwn(rows, id)) throw Error('Duplicate atlas entry ' + id);
    rows[id] = Object.freeze({kind, target, note:[fa, en]});
  }
}
const direct=(ids,target,fa,en)=>add(ids,'direct',target,fa,en);
const related=(ids,target,fa,en)=>add(ids,'related',target,fa,en);
const only=(ids,fa,en)=>add(ids,'reference',null,fa,en);
const state=(ids,fa,en)=>add(ids,'conditional',null,fa,en);

direct([102],'main','بازگشت به فهرست دانلودها و درخت گروه‌ها','Return to the download table and category tree.');
direct([148],'add','ورود نشانی مستقیم و اطلاعات ورود اختیاری','Enter a direct URL with optional sign-in.');
related([130],'add','پس از ورود نشانی، نام و مقصد فایل را بررسی کنید.','Enter a URL first, then review the file name and destination.');
direct([103,363],'progress:status','نمایش سرعت، پیشرفت و وضعیت اتصال‌ها','View rate, progress and connection details.');
direct([365],'progress:limit','ویرایش محدودیت سرعت فایل انتخابی','Edit the selected file’s transfer limit.');
direct([364],'progress:after','گزینه‌های پایان دانلود؛ بدون تغییر وضعیت رایانه','Completion options. No automatic power actions.');
direct([286],'complete','مشاهدهٔ نتیجهٔ یک دانلود تکمیل‌شده','Review a completed download.');
direct([135],'properties','بررسی مشخصات فایل و شناسهٔ صحت آن','Inspect a transfer and its checksum.');
related([298],'settings:downloads','تنظیم رفتار افزودن نشانی تکراری؛ بدون بازنویسی فایل','Set the duplicate URL policy. No overwrite.');
direct([280],'batch','ایجاد لینک‌های پیاپی با جایگزین عددی یا حرفی','Generate a sequence of numbered or lettered URLs.');
related([228],'grabber','پالایش لینک‌های متن یا HTML محلی، بدون اجرای صفحه','Filter links in local text or HTML. No page execution.');
related([279],'add','برای ورود موقت، گزینهٔ ورود را در نشانی HTTPS فعال کنید.','Use sign-in on an HTTPS link for this transfer only.');
only([196],'فهرست محتوای آرشیو در برنامه پیاده‌سازی نشده است.','Archive preview is not implemented.');
state([338,339],'هنگام حذف از فهرست، تأیید جداگانه خواسته می‌شود.','A confirmation appears when removing a transfer from the list.');
related([345],'settings:downloads','برای «دانلود بعداً» نمایش پنجرهٔ انتخاب صف را فعال کنید.','Enable the queue picker for Download later.');

related([139,231],'settings:general','تنظیمات عمومی؛ افزونهٔ مرورگر نصب نمی‌شود.','General preferences. No browser extension is installed.');
direct([294],'settings:types','گروه‌بندی خودکار بر اساس پسوند فایل','Set categories by file extension.');
direct([143],'settings:save','پوشهٔ پیش‌فرض و مسیر هر گروه','Set default and per-category folders.');
direct([291],'settings:downloads','تنظیم رفتار پنجره‌های دانلود','Configure how transfer dialogs open.');
direct([141],'settings:connection','تنظیم اتصال‌ها و محدودیت‌های دانلود','Change transfer and connection limits.');
related([140],'settings:proxy','وضعیت تنظیمات شبکه و پشتیبانی از پراکسی','Review the available proxy settings.');
related([145],'settings:sites','اطلاعات ورود دائمی ذخیره نمی‌شوند.','Sign-in details are not stored permanently.');
related([185],'settings:dial','نمایش وضعیت قابلیت؛ تغییر اتصال ویندوز فعال نیست.','Status only. Windows dial-up control is not enabled.');
direct([195],'settings:sounds','فعال‌سازی و پخش آزمایشی صدای پایان دانلود','Enable or preview the completion sound.');
only([369],'تنظیم پیشرفتهٔ جداگانه برای هر پروتکل وجود ندارد.','No separate per-protocol proxy editor.');
only([146],'این برنامه مخزن گذرواژه ندارد.','There is no stored account editor.');
only([193],'فهرست مستقلِ شروع خودکار بر اساس پسوند فعال نیست.','No standalone automatic-start extension list.');
related([226],'settings:connection','استثناهای اتصال برای نام دقیق میزبان یا نشانی IPv4','Set connection rules for exact hosts or IPv4 addresses.');
direct([337],'limiter','تنظیم سقف سرعت مشترک بین همهٔ فایل‌ها','Set the shared rate limit across transfers.');
related([367,507],'settings:downloads','گزینه‌های پنجرهٔ شروع و پیشرفت در تنظیمات دانلودها','Start and progress options live in Download preferences.');
only([494],'این برنامه اسکنر خارجی را خودکار اجرا نمی‌کند.','The app does not launch an external scanner.');
only([186,184],'این برنامه اتصال مودم ویندوز را مدیریت نمی‌کند.','Windows dial-up is not managed here.');

direct([308,306],'scheduler:schedule','برنامهٔ زمانی صف فقط هنگام باز بودن برنامه اجرا می‌شود.','Queue schedules run while the app is open.');
direct([307],'scheduler:files','مرتب‌سازی فایل‌های صف و تعداد دانلود هم‌زمان','Order queue entries and set concurrency.');
related([309],'scheduler:limits','تنظیم نرخ دریافت فایل‌های صف؛ متفاوت از سهمیهٔ حجمی','Apply queue file rates, not a volume quota.');
direct([310],'queue','تعریف صف دانلود جدید','Create a download queue.');
related([332],'help:schedule','راهنمای زمان‌بندی صف‌ها','Read about scheduled queues.');
only([150,292],'خاموش یا راه‌اندازی مجدد رایانه به‌صورت خودکار انجام نمی‌شود.','No automatic system shutdown or restart.');

direct([204],'category','تعریف نام، پسوندها، میزبان‌ها و پوشهٔ گروه','Set category name, extensions, hosts and destination.');
direct([209],'columns','انتخاب و مرتب‌سازی ستون‌های جدول','Select and order table columns.');
related([208],'settings:general','زبان رابط در تنظیمات عمومی انتخاب می‌شود.','Change the interface language in General.');
direct([191],'export','برون‌بری فهرست با فرمت متنی یا JSON','Export a list as plain text or FluxDesk JSON.');
direct([487],'find','جست‌وجو بر اساس نام، توضیح و نوع تطابق','Search by name, description and match mode.');
related([505,506],'find','جست‌وجوی فایل با گزینه‌های تطابق','Open file search with match options.');
related([187],'help:drop','راهنمای کشیدن و رها کردن لینک‌ها','Read how to drop links onto the window.');

only([296,297,229,334,335,340,348,349,341,370,488,381,489,302,303,304,305,236,342],
  'این قابلیت به ادغام با مرورگر نیاز دارد و در این نسخه فعال نیست.',
  'Browser integration is not included in this build.');

related([239,257],'grabber','پروژهٔ محلی با متن یا HTML، بدون خزش خودکار وب','Start a local text or HTML project. No remote crawling.');
related([259,240,241],'grabber','انتخاب و دسته‌بندی لینک‌ها پس از بررسی متن محلی','Select and categorize links after reviewing local text.');
only([264,244,245,262],'مدیریت پیشرفتهٔ پیمایش سایت و فیلترهای آن فعال نیست.','No site traversal or advanced crawler filter manager.');
only([268,269,270],'گروه‌های محلی جایگزین پرونده‌های پروژهٔ مستقل هستند.','Local groupings replace separate project files.');
only([271,281,284],'گردآوری محلی، پردازش و زمان‌بندی مستقل سایت ندارد.','The local collector has no separate site processing schedule.');

direct([100],'about','مشخصات برنامه و مجوز قلم‌ها','View application details and font licenses.');
direct([105],'tips','مرور نکته‌ها و نحوهٔ نمایش آن‌ها','Browse tips and choose when to show them.');
only([138],'برنامه مستقل است و شمارهٔ سریال IDM را دریافت نمی‌کند.','FluxDesk does not collect or validate IDM license keys.');
only([144,182,190,290],'این برنامه از سرویس به‌روزرسانی IDM استفاده نمی‌کند.','This app does not use the IDM update service.');
only([147,194,230,344,352],'این اعلان پنجرهٔ مستقلی در برنامه ندارد.','This notification has no standalone window in FluxDesk.');
only([232,336],'گزارش‌های برنامه برای ناشر دیگری ارسال نمی‌شوند.','No reports are transmitted to a third-party publisher.');
state([300],'تأیید و انصراف همراه با عملیات مربوط نمایش داده می‌شوند.','Confirmation appears in the relevant workflow.');
add([242,504,30721,30734],'internal',null,'قالب داخلی ویندوز است و فرمان مستقلی ندارد.','Internal framework template with no standalone action.');

export const routes = Object.freeze(rows);

/* Navigation to another diagram only. These are relationships, not executable
 * actions. In particular, no destructive command or shell entry can run here. */
export const diagramByCommand = Object.freeze({
  32771:148, 34024:280, 34036:228, 33010:239, 32809:187, 32821:191, 32823:191,
  32772:352, 32774:103, 32775:339, 32776:103, 33009:148, 32778:103, 32779:103,
  32794:338, 34040:506, 34041:505, 32801:308, 34026:307, 34028:307, 34033:337,
  34034:337, 34035:337, 32781:139, 32825:102, 33002:209, 32841:208, 34029:308,
  34022:239, 106:105, 32787:182, 32786:100, 32783:138, 1458:257, 1438:270,
  1442:269, 34020:268, 34013:270, 34014:270, 34015:270, 34016:270, 1457:262,
  34021:284, 32789:148, 32790:103, 32791:103, 32792:103, 32793:339, 32795:139,
  32798:308, 34030:308, 34031:308, 1398:239, 1401:241, 1353:241, 1354:241,
  1432:241, 1433:241, 1434:345, 34025:241, 34023:271
});
