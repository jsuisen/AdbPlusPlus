import android.content.Context;
import android.content.ClipboardManager;
import android.content.ClipData;
import android.os.Looper;

// 设备端文本注入 helper：设置剪贴板文本，供随后 adb input keyevent PASTE 粘贴。
// app_process 直接跑，无需安装 APK。argv[0] = 要设置的文本。
public class ClipSetter {
    public static void main(String[] args) {
        if (args.length < 1) { System.err.println("NO_TEXT"); System.exit(2); }
        String text = args[0];
        try {
            // scrcpy 同款：ActivityThread.systemMain() 取 system context。
            // systemMain 内部会 new Handler，主线程的 Looper 必须先 prepare。
            Looper.prepare();
            Class<?> atClass = Class.forName("android.app.ActivityThread");
            java.lang.reflect.Method systemMain = atClass.getDeclaredMethod("systemMain");
            systemMain.setAccessible(true);
            Object at = systemMain.invoke(null);
            java.lang.reflect.Method getSystemContext = atClass.getDeclaredMethod("getSystemContext");
            getSystemContext.setAccessible(true);
            Context ctx = (Context) getSystemContext.invoke(at);
            if (ctx == null) { System.err.println("NO_CONTEXT"); System.exit(3); }
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null) { System.err.println("NO_CLIPBOARD_SERVICE"); System.exit(4); }
            cm.setPrimaryClip(ClipData.newPlainText("adbpp", text));
            // 参数 verify 时用 IClipboard.getPrimaryClip("android") 读回，包名与 set 时一致
            if (args.length >= 2 && "verify".equals(args[1])) {
                java.lang.reflect.Field f = null;
                for (java.lang.reflect.Field ff : ClipboardManager.class.getDeclaredFields()) {
                    if (ff.getType().getName().contains("IClipboard")) { f = ff; break; }
                }
                if (f == null) { System.out.println("NO_SERVICE_FIELD"); System.exit(0); }
                f.setAccessible(true);
                Object svc = f.get(cm);
                java.lang.reflect.Method get = svc.getClass().getMethod("getPrimaryClip", String.class);
                Object clip = get.invoke(svc, "android");
                if (clip == null) { System.out.println("VERIFY_NULL"); System.exit(0); }
                java.lang.reflect.Method getItem = clip.getClass().getMethod("getItemAt", int.class);
                Object item = getItem.invoke(clip, 0);
                java.lang.reflect.Method getText = item.getClass().getMethod("getText");
                System.out.println("VERIFY:" + String.valueOf(getText.invoke(item)));
            } else {
                System.out.println("SET_OK");
            }
            System.exit(0);
        } catch (Throwable e) {
            System.err.println("EXCEPTION:" + e);
            Throwable c = e.getCause();
            while (c != null) { System.err.println("CAUSE:" + c); c = c.getCause(); }
            e.printStackTrace();
            System.exit(6);
        }
    }
}
