import Foundation
import Security

/// M5 (docs/architecture/mobile-admin-vendor-access.md O3): the session's device key. An EC P-256 key created in the Secure
/// Enclave (a software keychain key only where the enclave is missing, e.g. the simulator; reported as `hardwareBacked: false`).
/// The private half never leaves the keychain; JS gets the public half as SubjectPublicKeyInfo and DER signatures over the bytes it
/// passes in (the messages themselves are built in JS, apps/mobile/src/auth/deviceKey.ts).
///
/// No biometric flag on the key on purpose: refresh runs from a timer and on return to the foreground, where a Face ID prompt per
/// refresh would fail or nag. The app's lock screen (expo-local-authentication) covers the unlocked-phone case instead.
/// Kept free of ExpoModulesCore so tests/run-host-tests.sh can compile it on a Mac.
enum DeviceKeyError: Error, Equatable {
  case noKey
  case failed(String)
}

enum DeviceKeyMath {
  /// DER prefix of an EC P-256 SubjectPublicKeyInfo (id-ecPublicKey, prime256v1, BIT STRING of 66 bytes).
  static let p256SpkiPrefix: [UInt8] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A,
    0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
  ]

  /// SecKeyCopyExternalRepresentation gives the raw X9.63 point (0x04 || X || Y, 65 bytes); the server wants an SPKI.
  static func spki(fromX963 point: Data) -> Data? {
    guard point.count == 65, point.first == 0x04 else { return nil }
    return Data(p256SpkiPrefix) + point
  }
}

struct DeviceKeyStore {
  let tag: String

  init(tag: String = "app.renoda.device-key.v1") { self.tag = tag }

  private var tagData: Data { Data(tag.utf8) }

  private func query() -> [String: Any] {
    [
      kSecClass as String: kSecClassKey,
      kSecAttrApplicationTag as String: tagData,
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
    ]
  }

  /// Replaces any earlier key. Returns the public key (SPKI, base64) and whether the Secure Enclave holds it.
  func create() throws -> (publicKey: String, hardwareBacked: Bool) {
    delete()
    if let key = try? makeKey(enclave: true) { return (try publicKey(of: key), true) }
    let key = try makeKey(enclave: false)
    return (try publicKey(of: key), false)
  }

  private func makeKey(enclave: Bool) throws -> SecKey {
    var error: Unmanaged<CFError>?
    var flags: SecAccessControlCreateFlags = []
    if enclave { flags.insert(.privateKeyUsage) }
    // After first unlock: a refresh may run while the screen is locked; never restored to another device.
    guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, flags, &error) else {
      throw DeviceKeyError.failed("access control")
    }
    var attributes: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String: 256,
      kSecPrivateKeyAttrs as String: [
        kSecAttrIsPermanent as String: true,
        kSecAttrApplicationTag as String: tagData,
        kSecAttrAccessControl as String: access,
      ] as [String: Any],
    ]
    if enclave { attributes[kSecAttrTokenID as String] = kSecAttrTokenIDSecureEnclave }
    guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
      throw DeviceKeyError.failed(enclave ? "enclave" : "software")
    }
    return key
  }

  private func load() throws -> SecKey {
    var q = query()
    q[kSecReturnRef as String] = true
    var item: CFTypeRef?
    let status = SecItemCopyMatching(q as CFDictionary, &item)
    guard status == errSecSuccess, let found = item else {
      if status == errSecItemNotFound { throw DeviceKeyError.noKey }
      throw DeviceKeyError.failed("keychain \(status)")
    }
    // swiftlint:disable:next force_cast
    return found as! SecKey
  }

  func exists() -> Bool { (try? load()) != nil }

  func publicKey() throws -> String { try publicKey(of: load()) }

  /// ECDSA P-256 over SHA-256 of `message`, DER-encoded, base64.
  func sign(_ message: Data) throws -> String {
    try DeviceKeyStore.sign(message, with: load())
  }

  static func sign(_ message: Data, with key: SecKey) throws -> String {
    var error: Unmanaged<CFError>?
    guard let signature = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, message as CFData, &error) as Data? else {
      throw DeviceKeyError.failed("sign")
    }
    return signature.base64EncodedString()
  }

  @discardableResult
  func delete() -> Bool {
    let status = SecItemDelete(query() as CFDictionary)
    return status == errSecSuccess || status == errSecItemNotFound
  }

  private func publicKey(of privateKey: SecKey) throws -> String {
    try DeviceKeyStore.spkiBase64(of: privateKey)
  }

  static func spkiBase64(of privateKey: SecKey) throws -> String {
    var error: Unmanaged<CFError>?
    guard let pub = SecKeyCopyPublicKey(privateKey),
      let point = SecKeyCopyExternalRepresentation(pub, &error) as Data?,
      let spki = DeviceKeyMath.spki(fromX963: point)
    else { throw DeviceKeyError.failed("public key") }
    return spki.base64EncodedString()
  }
}
