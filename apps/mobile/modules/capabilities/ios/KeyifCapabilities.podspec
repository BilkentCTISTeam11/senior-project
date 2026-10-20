Pod::Spec.new do |s|
  s.name = 'KeyifCapabilities'
  s.version = '0.1.0'
  s.summary = 'Keyif hardware capability class'
  s.description = 'Reports hardware capability and presents an on-device RoomPlan capture flow.'
  s.license = { :type => 'MIT' }
  s.author = 'Keyif'
  s.homepage = 'https://github.com/BilkentCTISTeam11/senior-project'
  s.platforms = { :ios => '17.0' }
  s.swift_version = '5.9'
  s.source = { :git => 'https://github.com/BilkentCTISTeam11/senior-project.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'RoomPlan', 'AVFoundation', 'UIKit', 'QuickLook', 'ARKit', 'RealityKit'
  detector_included = File.exist?(File.join(__dir__, 'Detector', 'RenodaDetector.mlmodelc')) && ENV['KEYIF_DETECTOR'] == '1'
  if detector_included
    s.resources = 'Detector/RenodaDetector.mlmodelc'
    Pod::UI.warn 'Including local private RenodaDetector model for Debug only; Release builds will fail. Remove after field test.'
  end
  s.preserve_paths = 'DetectorReleaseGuard.sh'
  s.script_phase = {
    :name => 'Reject private detector weights in Release',
    :execution_position => :before_compile,
    :script => "KEYIF_DETECTOR_INCLUDED=#{detector_included ? '1' : '0'} /bin/sh \"${PODS_TARGET_SRCROOT}/DetectorReleaseGuard.sh\""
  }
  s.source_files = '**/*.{h,m,swift}'
  # The explicit condition documents that the probe compiles only in Debug;
  # CocoaPods already supplies DEBUG, so this is intentionally redundant.
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES', 'SWIFT_COMPILATION_MODE' => 'wholemodule',
    'SWIFT_ACTIVE_COMPILATION_CONDITIONS[config=Debug]' => '$(inherited) DEBUG' }
end
