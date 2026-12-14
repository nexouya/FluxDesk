# راهنمای دسکتاپ FluxDesk در Arch Linux

**اگر دانلود باید ادامه پیدا کند، پنجره را کوچک کنید.** دکمهٔ × در پنجرهٔ اصلی فقط وقتی برنامه را کوچک می‌کند که FluxDesk هم آیکون را ساخته باشد و هم میزبان سینی سیستم را تشخیص دهد. در غیر این صورت × درخواست ذخیره‌سازی و خروج است. برای بستن کامل از «خروج» یا «خروج از FluxDesk» در منوی آیکون استفاده کنید. بستن پنجرهٔ مستقلِ پیشرفت، دستور لغو دانلود نیست.

این راهنما مربوط به نسخهٔ بومی لینوکس است. دستورات را در ترمینال همان نشست گرافیکی و با کاربر معمولی اجرا کنید. در مثال‌ها، `fluxdesk` نام فرمان نصب‌شده است. اگر فایل اجرایی را مستقیم از پوشه‌اش باز می‌کنید، به‌جایش `./fluxdesk` بگذارید. برای هر آزمایشِ اجرای مجدد، ابتدا از برنامه خارج شوید تا دو فرایند روی یک پروفایل کار نکنند.

## ۱. اجرا و پیش‌نیازها

```sh
printf 'desktop=%s session=%s\n' "$XDG_CURRENT_DESKTOP" "$XDG_SESSION_TYPE"
pacman -Q gtk3 webkit2gtk-4.1 libappindicator
fluxdesk
```

نسخهٔ لینوکس برای رابط به GTK 3 و WebKitGTK با API 4.1 نیاز دارد، نه WebView2 ویندوز. کتابخانهٔ آیکون هم باید در زمان اجرا موجود باشد. اگر این بسته‌ها را ندارید، با توجه به اینکه دستور زیر **کل سیستم را هم به‌روز می‌کند**، آن را هنگام به‌روزرسانی عادی Arch اجرا کنید:

```sh
sudo pacman -Syu --needed gtk3 webkit2gtk-4.1 libappindicator
```

بستهٔ Arch از `libappindicator` استفاده می‌کند. اگر فایل اجرایی را جداگانه گرفته‌اید، [بارگذار آیکون](https://docs.rs/libappindicator-sys/0.10.0/src/libappindicator_sys/lib.rs.html) کتابخانهٔ [Ayatana](https://archlinux.org/packages/extra/x86_64/libayatana-appindicator/files/) را هم می‌شناسد؛ نصب هر دو برای اجرای مستقیم لازم نیست. این‌ها وابستگی‌های کلیدی عیب‌یابی‌اند، نه فهرست کامل ابزارهای ساخت. [پیش‌نیازهای Tauri](https://v2.tauri.app/start/prerequisites/)، [WebKitGTK در Arch](https://archlinux.org/packages/extra/x86_64/webkit2gtk-4.1/)، [کتابخانهٔ آیکون](https://archlinux.org/packages/extra/x86_64/libappindicator/files/) و [راهنمای pacman](https://man.archlinux.org/man/pacman.8.en).

## ۲. آیکون کجاست؟

- **KDE Plasma:** اول فهرست آیکون‌های مخفی را باز کنید. از تنظیمات ویجت **System Tray**، بخش **Entries**، نمایش FluxDesk را روی حالت همیشه‌نمایان قرار دهید. اگر ویجت را از پنل برداشته‌اید، دوباره آن را اضافه کنید. [راهنمای Plasma](https://userbase.kde.org/Plasma/SystemTray)
- **GNOME Shell:** نصب کتابخانهٔ AppIndicator به‌تنهایی یک میزبان سینی نمی‌سازد. اگر میزبان ندارید، افزونهٔ [AppIndicator and KStatusNotifierItem Support](https://extensions.gnome.org/extension/615/appindicator-support/) را از بستهٔ رسمی Arch نصب و فعال کنید. دستور اول به‌روزرسانی کامل سیستم هم انجام می‌دهد.

```sh
sudo pacman -Syu --needed gnome-shell-extension-appindicator
gnome-extensions enable appindicatorsupport@rgcjonas.gmail.com
gnome-extensions info appindicatorsupport@rgcjonas.gmail.com
```

اگر افزونهٔ تازه‌نصب‌شده هنوز شناسایی نمی‌شود، کارهای باز را ذخیره کنید، یک‌بار از **نشست دسکتاپ** خارج شوید و پس از ورود دوباره دستور فعال‌سازی را تکرار کنید. [شناسهٔ افزونه در Arch](https://archlinux.org/packages/extra/any/gnome-shell-extension-appindicator/files/) و [راهنمای gnome-extensions](https://man.archlinux.org/man/gnome-extensions.1.en).

**تست میزبان** در هر دو دسکتاپ:

```sh
test -n "$DBUS_SESSION_BUS_ADDRESS" && echo 'Session D-Bus address is set'
busctl --user --auto-start=no get-property org.kde.StatusNotifierWatcher \
  /StatusNotifierWatcher org.kde.StatusNotifierWatcher IsStatusNotifierHostRegistered
```

- `b true`: یک میزبان ثبت شده، نه لزوماً آیکون FluxDesk. منوی خود آیکون و فرمان‌های نمایش و خروج را هم بررسی کنید.
- `b false`، خطای نبود سرویس، یا نبود آدرس نشست: تا رفع مشکل، از دکمهٔ کوچک‌سازی استفاده کنید و برای ادامهٔ دانلود به × تکیه نکنید. اگر نشست شما به‌جای Plasma یا GNOME فقط یک مدیر پنجره دارد، پنلی با پشتیبانی StatusNotifier لازم است.
- از منوی آیکون استفاده کنید؛ معمولاً با کلیک راست باز می‌شود. در این ساخت، «کوچک کردن FluxDesk» روی لینوکس پنجره را کوچک می‌کند تا حتی پس از ناپدیدشدن پنل از طریق تعویض پنجره‌ها برگردد. عملکرد تک‌کلیک و دابل‌کلیک نسخهٔ ویندوز را از پیاده‌سازی AppIndicator انتظار نداشته باشید.

[رابط واقعی میزبان](https://raw.githubusercontent.com/ubuntu/gnome-shell-extension-appindicator/master/interfaces-xml/StatusNotifierWatcher.xml)، [معنای ثبت میزبان](https://specifications.freedesktop.org/status-notifier-item/latest/status-notifier-watcher.html)، [دستور busctl](https://man.archlinux.org/man/busctl.1.en) و [محدودیت رویدادهای سینی در Tauri](https://docs.rs/tauri/latest/tauri/tray/enum.TrayIconEvent.html).

## ۳. انتخاب پوشه و باز کردن فایل

در **تنظیمات ← ذخیره در ← پوشهٔ پیش‌فرض ← انتخاب پوشه** یک مسیر محلی قابل‌نوشتن برگزینید. اگر برای یک گروه مسیر جداگانه ذخیره کرده‌اید، همان مسیر می‌تواند جای مسیر عمومی را بگیرد. یک نشانی مجازی مثل `smb://` لزوماً مسیر محلی قابل استفاده در این برنامه نیست. [رفتار GTK برای مسیرهای غیرمحلی](https://docs.gtk.org/gtk3/method.FileChooser.get_filename.html)

انتخابگر GTK می‌تواند مستقیماً یا از طریق سرویس دسکتاپ (Portal) باز شود. برای مقایسه، هر بار فقط **یکی** از دستورهای زیر را اجرا کنید. این تنظیم‌ها بعد از خروج ذخیره نمی‌شوند:

```sh
GTK_USE_PORTAL=0 fluxdesk
```

```sh
GTK_USE_PORTAL=1 fluxdesk
```

اگر فقط حالت دوم مشکل دارد، پشتیبان مناسب دسکتاپ را بررسی کنید: [KDE](https://archlinux.org/packages/extra/x86_64/xdg-desktop-portal-kde/)، [GNOME](https://archlinux.org/packages/extra/x86_64/xdg-desktop-portal-gnome/) یا [GTK برای نشست‌های دیگر](https://archlinux.org/packages/extra/x86_64/xdg-desktop-portal-gtk/). نیازی به نصب هر سه نیست. برای انتخاب **پوشه**، رابط FileChooser باید نسخهٔ ۳ یا بالاتر باشد:

```sh
busctl --user get-property org.freedesktop.portal.Desktop \
  /org/freedesktop/portal/desktop org.freedesktop.portal.FileChooser version
```

پاسخی مثل `u 4` کافی است، اما فقط نشان می‌دهد API موجود است. برای تأیید عملی، یک‌بار «انصراف» را بزنید و ببینید مسیر تغییر نمی‌کند؛ سپس یک مسیر با فاصله و حروف فارسی انتخاب کنید، تنظیمات را ذخیره و دوباره باز کنید. اگر پورتال مناسب در دسترس نیست، GTK ممکن است به انتخابگر خودش برگردد. [انتخابگر GTK](https://docs.gtk.org/gtk3/class.FileChooserNative.html)، [رفتار GTK_USE_PORTAL](https://raw.githubusercontent.com/GNOME/gtk/gtk-3-24/gtk/gtkprivate.c)، [شرط نسخهٔ ۳ در GTK](https://raw.githubusercontent.com/GNOME/gtk/gtk-3-24/gtk/gtkfilechoosernativeportal.c) و [انتخاب پشتیبان پورتال](https://flatpak.github.io/xdg-desktop-portal/docs/portals.conf.html).

**«باز کردن» عمل نمی‌کند؟** برای فایل‌های مجاز و کامل‌شده، FluxDesk برنامهٔ پیش‌فرض را از GIO می‌گیرد. فرمان‌های زیر فقط وضعیت را می‌خوانند. اگر برنامه‌ای ثبت نشده، از تنظیمات دسکتاپ برنامهٔ پیش‌فرض آن نوع را تعیین کنید. «باز کردن با…» انتخابگر برنامهٔ GTK را باز می‌کند و با انتخاب پوشه متفاوت است.

```sh
gio mime inode/directory
gio mime application/pdf
```

[راهنمای gio](https://man.archlinux.org/man/gio.1.en) و [انتخابگر برنامهٔ GTK](https://docs.gtk.org/gtk3/class.AppChooserDialog.html).

## ۴. Wayland و پنجره‌های خالی

با `Ctrl+N` پنجرهٔ افزودن آدرس را باز کنید و پنجرهٔ اصلی را کوچک کنید. پنجرهٔ جدید باید مستقل بماند. جای دقیق پنجره، تمرکز اولیه و گروه‌بندی در نوار وظیفه را مدیر پنجره هم کنترل می‌کند. هم‌پوشانی یا شروع در مرکز صفحه به‌تنهایی به معنی داخلی بودن پنجره نیست. [جای‌گذاری پنجره در GTK](https://docs.gtk.org/gtk3/method.Window.move.html)

اگر در نشست Wayland پنجره سفید یا سیاه می‌ماند، ابتدا برنامه را از ترمینال اجرا کنید و خطای WebKit، EGL یا Wayland را یادداشت کنید. سپس این دو مسیر را **جداگانه** امتحان کنید:

```sh
GDK_BACKEND=wayland fluxdesk
```

```sh
GDK_BACKEND=x11 fluxdesk
```

دومی روی Wayland فقط وقتی قابل تفسیر است که [XWayland](https://archlinux.org/packages/extra/x86_64/xorg-xwayland/) و نمایشگر X در نشست موجود باشند. خطای `cannot open display` به‌تنهایی خرابی هستهٔ دانلود نیست. اگر فقط یکی کار کرد، از همان فرمان برای اجرا استفاده کنید و در گزارش خطا نوع نشست، نسخهٔ WebKitGTK و خروجی مربوط به نمایش را بنویسید. آدرس‌های خصوصی دانلود و اطلاعات ورود را از گزارش حذف کنید. [انتخاب backend در GTK](https://docs.gtk.org/gdk3/func.set_allowed_backends.html) و [پشتیبانی Wayland](https://docs.gtk.org/gtk3/wayland.html).

متغیرهای رندر WebKit را برای همهٔ برنامه‌ها در پروفایل کاربر تغییر ندهید. اگر قبلاً `WEBKIT_DISABLE_DMABUF_RENDERER` تنظیم شده، برای یک اجرا با `env -u WEBKIT_DISABLE_DMABUF_RENDERER fluxdesk` هم مقایسه کنید؛ این گزینه در نسخه‌ها و درایورهای مختلف رفتار یکسانی ندارد. [گزارش Wayland در WebKit](https://bugs.webkit.org/show_bug.cgi?id=280210) و [مشکل ثبت‌شده هنگام غیرفعال‌کردن DMABUF](https://bugs.webkit.org/show_bug.cgi?id=324730).

---

**مرز شواهد:** این دستورها راهنمای بررسی در دسکتاپ خودتان هستند، نه ادعای اجرای موفق روی KDE یا GNOME. اجرای تست هسته، ساخت بسته، یا بازشدن در نمایشگر مجازی به‌تنهایی تأیید تعامل واقعی پنل، انتخابگر فایل و Wayland نیست.
