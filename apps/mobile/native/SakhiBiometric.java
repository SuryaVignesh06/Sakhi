package com.sakhi.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * SakhiBiometric — the phone's fingerprint standing in for the laptop's.
 *
 * Keeps one small secret (the desktop's PIN or password) so that unlocking the
 * laptop from the phone is "touch the sensor" rather than "type the PIN again".
 *
 * How it is kept: AES-GCM under an Android Keystore key created with
 * userAuthenticationRequired and a per-use timeout of zero, so the key cannot
 * be used — not even by this app — without a fresh STRONG biometric. The
 * cipher is unlocked inside the BiometricPrompt via a CryptoObject, which is
 * the pattern Android documents for exactly this; a prompt that merely returns
 * "ok" and then reads a plaintext preference would be theatre. Enrolling a new
 * fingerprint invalidates the key, so a secret saved today cannot be released
 * by a finger added tomorrow.
 *
 * Ciphertext goes in a private SharedPreferences file. Nothing leaves the
 * device: the JS side hands the plaintext to the desktop over the paired
 * connection, once, and drops it.
 *
 * Methods: available(), has(key), store(key, value, title, subtitle),
 *          load(key, title, subtitle), clear(key).
 */
@CapacitorPlugin(name = "SakhiBiometric")
public class SakhiBiometric extends Plugin {
  private static final String KEYSTORE = "AndroidKeyStore";
  private static final String KEY_ALIAS = "sakhi.unlock.v1";
  private static final String PREFS = "sakhi.biometric";
  private static final int AUTH = BiometricManager.Authenticators.BIOMETRIC_STRONG;

  private SharedPreferences prefs() {
    return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
  }

  @PluginMethod
  public void available(PluginCall call) {
    JSObject ret = new JSObject();
    int can = BiometricManager.from(getContext()).canAuthenticate(AUTH);
    boolean ok = can == BiometricManager.BIOMETRIC_SUCCESS && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M;
    ret.put("available", ok);
    if (!ok) {
      switch (can) {
        case BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED: ret.put("reason", "No face or fingerprint is set up on this phone yet."); break;
        case BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE: ret.put("reason", "This phone has no face or fingerprint unlock."); break;
        case BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE: ret.put("reason", "Face / fingerprint unlock is busy or unavailable."); break;
        default: ret.put("reason", "Face / fingerprint is not available on this phone."); break;
      }
    }
    call.resolve(ret);
  }

  @PluginMethod
  public void has(PluginCall call) {
    String key = call.getString("key", "");
    JSObject ret = new JSObject();
    ret.put("present", key.length() > 0 && prefs().contains(key));
    call.resolve(ret);
  }

  @PluginMethod
  public void clear(PluginCall call) {
    String key = call.getString("key", "");
    if (key.length() > 0) prefs().edit().remove(key).apply();
    call.resolve();
  }

  @PluginMethod
  public void store(final PluginCall call) {
    final String key = call.getString("key", "");
    final String value = call.getString("value", "");
    if (key.isEmpty() || value.isEmpty()) { call.reject("A key and a value are required."); return; }
    final Cipher cipher;
    try {
      cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.ENCRYPT_MODE, secretKey(true));
    } catch (KeyPermanentlyInvalidatedException e) {
      // A fingerprint was added or removed since the key was made: start over.
      deleteKey(); prefs().edit().clear().apply();
      call.reject("Your face or fingerprints changed on this phone. Set it up again.");
      return;
    } catch (Exception e) {
      call.reject("Could not prepare secure storage: " + e.getMessage());
      return;
    }
    prompt(call, cipher, call.getString("title", "Confirm it's you"), call.getString("subtitle", ""), new OnUnlocked() {
      @Override public void run(Cipher c) throws Exception {
        byte[] ct = c.doFinal(value.getBytes(StandardCharsets.UTF_8));
        String packed = Base64.encodeToString(c.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
        prefs().edit().putString(key, packed).apply();
        call.resolve();
      }
    });
  }

  @PluginMethod
  public void load(final PluginCall call) {
    final String key = call.getString("key", "");
    String packed = key.isEmpty() ? null : prefs().getString(key, null);
    if (packed == null) { JSObject r = new JSObject(); r.put("value", (String) null); call.resolve(r); return; }
    final String[] parts = packed.split(":", 2);
    if (parts.length != 2) { prefs().edit().remove(key).apply(); JSObject r = new JSObject(); r.put("value", (String) null); call.resolve(r); return; }
    final Cipher cipher;
    try {
      cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.DECRYPT_MODE, secretKey(false), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
    } catch (KeyPermanentlyInvalidatedException e) {
      deleteKey(); prefs().edit().clear().apply();
      call.reject("Your face or fingerprints changed on this phone. Set it up again.");
      return;
    } catch (Exception e) {
      call.reject("Could not open secure storage: " + e.getMessage());
      return;
    }
    prompt(call, cipher, call.getString("title", "Confirm it's you"), call.getString("subtitle", ""), new OnUnlocked() {
      @Override public void run(Cipher c) throws Exception {
        byte[] pt = c.doFinal(Base64.decode(parts[1], Base64.NO_WRAP));
        JSObject r = new JSObject();
        r.put("value", new String(pt, StandardCharsets.UTF_8));
        call.resolve(r);
      }
    });
  }

  // ── the prompt ──────────────────────────────────────────────────────────

  private interface OnUnlocked { void run(Cipher c) throws Exception; }

  private void prompt(final PluginCall call, final Cipher cipher, String title, String subtitle, final OnUnlocked then) {
    final FragmentActivity activity = getActivity();
    if (activity == null) { call.reject("No activity to show the fingerprint prompt on."); return; }
    final BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
      .setTitle(title)
      .setSubtitle(subtitle)
      .setAllowedAuthenticators(AUTH)
      .setNegativeButtonText("Cancel")
      .setConfirmationRequired(false)
      .build();
    activity.runOnUiThread(new Runnable() {
      @Override public void run() {
        BiometricPrompt p = new BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), new BiometricPrompt.AuthenticationCallback() {
          @Override public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
            try {
              Cipher c = result.getCryptoObject() != null ? result.getCryptoObject().getCipher() : cipher;
              then.run(c);
            } catch (Exception e) {
              call.reject("Secure storage failed: " + e.getMessage());
            }
          }
          @Override public void onAuthenticationError(int code, @NonNull CharSequence msg) {
            boolean cancelled = code == BiometricPrompt.ERROR_USER_CANCELED
              || code == BiometricPrompt.ERROR_NEGATIVE_BUTTON || code == BiometricPrompt.ERROR_CANCELED;
            call.reject(cancelled ? "The face / fingerprint check was cancelled." : msg.toString());
          }
          @Override public void onAuthenticationFailed() { /* one bad read; the prompt stays up */ }
        });
        p.authenticate(info, new BiometricPrompt.CryptoObject(cipher));
      }
    });
  }

  // ── the key ─────────────────────────────────────────────────────────────

  private SecretKey secretKey(boolean createIfMissing) throws Exception {
    KeyStore ks = KeyStore.getInstance(KEYSTORE);
    ks.load(null);
    KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
    if (entry instanceof KeyStore.SecretKeyEntry) return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
    if (!createIfMissing) throw new IllegalStateException("Nothing is saved yet.");

    KeyGenParameterSpec.Builder b = new KeyGenParameterSpec.Builder(KEY_ALIAS,
        KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setUserAuthenticationRequired(true);
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) b.setInvalidatedByBiometricEnrollment(true);
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      b.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
    } else {
      b.setUserAuthenticationValidityDurationSeconds(-1); // per-use, biometric only
    }
    KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
    kg.init(b.build());
    return kg.generateKey();
  }

  private void deleteKey() {
    try { KeyStore ks = KeyStore.getInstance(KEYSTORE); ks.load(null); ks.deleteEntry(KEY_ALIAS); } catch (Exception ignored) { }
  }
}
