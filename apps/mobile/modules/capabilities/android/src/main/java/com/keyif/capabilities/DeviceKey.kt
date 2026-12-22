package com.keyif.capabilities

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/**
 * M5 (docs/architecture/mobile-admin-vendor-access.md O3): the session's device key, an EC P-256 key in the Android keystore
 * (StrongBox when the phone has it, else the TEE; `hardwareBacked` says whether the keystore reports secure hardware). The private
 * half never leaves the keystore. JS builds the messages (apps/mobile/src/auth/deviceKey.ts); this only signs bytes.
 *
 * No user-authentication requirement on the key on purpose: refresh runs from a timer and on return to the foreground. The app's
 * lock screen (expo-local-authentication) covers the unlocked-phone case.
 */
class DeviceKeyStore(private val alias: String = "app.renoda.device-key.v1") {
  class NoKey : Exception("no device key")

  private fun keyStore(): KeyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }

  /** Replaces any earlier key. Returns the public key (SubjectPublicKeyInfo DER, base64) and whether hardware holds it. */
  fun create(): Pair<String, Boolean> {
    delete()
    val pair = try {
      generate(strongBox = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P)
    } catch (e: Exception) {
      // StrongBoxUnavailableException and friends: fall back to the TEE.
      generate(strongBox = false)
    }
    val spki = Base64.encodeToString(pair.public.encoded, Base64.NO_WRAP)
    return spki to isHardwareBacked(pair.private)
  }

  private fun generate(strongBox: Boolean) = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER).run {
    val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
    if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) spec.setIsStrongBoxBacked(true)
    initialize(spec.build())
    generateKeyPair()
  }

  private fun isHardwareBacked(key: PrivateKey): Boolean = try {
    val info = KeyFactory.getInstance(key.algorithm, PROVIDER).getKeySpec(key, KeyInfo::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      info.securityLevel == KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT ||
        info.securityLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX
    } else {
      @Suppress("DEPRECATION")
      info.isInsideSecureHardware
    }
  } catch (e: Exception) {
    false
  }

  /** ECDSA P-256 over SHA-256 of the UTF-8 bytes of `message`, DER-encoded, base64. */
  fun sign(message: String): String {
    val entry = keyStore().getEntry(alias, null) as? KeyStore.PrivateKeyEntry ?: throw NoKey()
    val signature = Signature.getInstance("SHA256withECDSA").run {
      initSign(entry.privateKey)
      update(message.toByteArray(Charsets.UTF_8))
      sign()
    }
    return Base64.encodeToString(signature, Base64.NO_WRAP)
  }

  fun delete(): Boolean = try {
    val store = keyStore()
    if (store.containsAlias(alias)) store.deleteEntry(alias)
    true
  } catch (e: Exception) {
    false
  }

  private companion object {
    const val PROVIDER = "AndroidKeyStore"
  }
}
