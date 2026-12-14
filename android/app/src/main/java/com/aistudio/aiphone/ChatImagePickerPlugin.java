package com.aistudio.aiphone;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ChatImagePicker")
public class ChatImagePickerPlugin extends Plugin {
    @PluginMethod
    public void pick(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("image/*")
            .putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/jpeg", "image/png", "image/webp"});
        getActivity().runOnUiThread(() -> {
            try {
                startActivityForResult(call, intent, "picked");
            } catch (RuntimeException ex) {
                call.reject("无法打开系统图片选择器");
            }
        });
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject data = new JSObject();
        data.put("id", call.getString("id"));
        if (result.getResultCode() == Activity.RESULT_OK) {
            Uri uri = result.getData() == null ? null : result.getData().getData();
            if (uri == null || !"content".equals(uri.getScheme())) {
                data.put("error", true);
            } else {
                data.put("uri", uri.toString());
            }
        }
        call.resolve(data);
    }
}
