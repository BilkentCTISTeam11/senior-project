package com.keyif.capabilities

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class CapabilitiesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("KeyifCapabilities")
    Function("getCapabilityClass") { "B" }
  }
}
