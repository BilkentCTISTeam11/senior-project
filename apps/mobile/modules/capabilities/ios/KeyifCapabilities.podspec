Pod::Spec.new do |s|
  s.name = 'KeyifCapabilities'
  s.version = '0.1.0'
  s.summary = 'Keyif hardware capability class'
  s.description = 'Reports whether RoomPlan capture is supported.'
  s.license = { :type => 'MIT' }
  s.author = 'Keyif'
  s.homepage = 'https://github.com/BilkentCTISTeam11/senior-project'
  s.platforms = { :ios => '16.0' }
  s.swift_version = '5.9'
  s.source = { :git => 'https://github.com/BilkentCTISTeam11/senior-project.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'RoomPlan'
  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES', 'SWIFT_COMPILATION_MODE' => 'wholemodule' }
end
