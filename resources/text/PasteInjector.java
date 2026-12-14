import android.os.Looper;
import android.view.KeyEvent;

// 设备端粘贴注入：用 InputManager.injectInputEvent 注入带 CTRL 元键的 V 键，
// 让获得焦点的 EditText 走标准 Ctrl+V 粘贴路径。app_process 直接跑，免 root。
// 4.4 上 `input keyevent 279`(KEYCODE_PASTE) 是硬件键事件，EditText 不响应，
// 必须发 KEYCODE_V + META_CTRL_ON 才能触发 android.R.id.paste。
public class PasteInjector {
    public static void main(String[] args) {
        try {
            Looper.prepare();
            Class<?> imClass = Class.forName("android.hardware.input.InputManager");
            Object im = imClass.getMethod("getInstance").invoke(null);
            java.lang.reflect.Method inject = imClass.getMethod("injectInputEvent", android.view.InputEvent.class, int.class);

            int ctrlOn = KeyEvent.META_CTRL_ON | KeyEvent.META_CTRL_LEFT_ON;
            long now = System.currentTimeMillis();
            // 按下 CTRL
            inject.invoke(im, new KeyEvent(now, now, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_CTRL_LEFT, 0, ctrlOn), 0);
            // 按下 V（带 CTRL）
            inject.invoke(im, new KeyEvent(now, now, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_V, 0, ctrlOn), 0);
            // 抬起 V
            inject.invoke(im, new KeyEvent(now, now, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_V, 0, ctrlOn), 0);
            // 抬起 CTRL
            inject.invoke(im, new KeyEvent(now, now, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_CTRL_LEFT, 0, 0), 0);
            System.out.println("PASTE_OK");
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
