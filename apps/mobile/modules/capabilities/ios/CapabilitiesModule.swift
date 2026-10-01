import ExpoModulesCore
import RoomPlan

public class CapabilitiesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("KeyifCapabilities")
    Function("getCapabilityClass") { () -> String in
      if #available(iOS 16.0, *) {
        return RoomCaptureSession.isSupported ? "A" : "B"
      }
      return "B"
    }
  }
}
