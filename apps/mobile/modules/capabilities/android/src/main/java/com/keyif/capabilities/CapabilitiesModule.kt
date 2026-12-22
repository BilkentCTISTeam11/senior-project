package com.keyif.capabilities

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class CapabilitiesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("KeyifCapabilities")
    Function("getCapabilityClass") { "B" }

    // M5: the session's device key (DeviceKey.kt). Results are plain maps: { ok, ... } or { ok: false, code }.
    AsyncFunction("deviceKeyCreate") {
      try {
        val (publicKey, hardwareBacked) = DeviceKeyStore().create()
        mapOf("ok" to true, "publicKey" to publicKey, "hardwareBacked" to hardwareBacked)
      } catch (e: Exception) {
        mapOf("ok" to false, "code" to "FAILED")
      }
    }
    AsyncFunction("deviceKeySign") { message: String ->
      try {
        mapOf("ok" to true, "signature" to DeviceKeyStore().sign(message))
      } catch (e: DeviceKeyStore.NoKey) {
        mapOf("ok" to false, "code" to "NO_KEY")
      } catch (e: Exception) {
        mapOf("ok" to false, "code" to "FAILED")
      }
    }
    AsyncFunction("deviceKeyDelete") { DeviceKeyStore().delete() }
  }
}
