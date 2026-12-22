// M5 host test (tests/run-host-tests.sh devicekey): the SPKI wrapping and the signature format of ios/DeviceKey.swift, with an
// in-memory software P-256 key. The Secure Enclave, the keychain item and its access rules need a real iPhone (see
// docs/architecture/mobile-admin-vendor-access.md, M5 notes).
import CryptoKit
import Foundation
import Security

nonisolated(unsafe) var failures = 0
func check(_ ok: Bool, _ what: String) {
  if !ok { failures += 1; print("FAIL: \(what)") }
}

func ephemeralKey() -> SecKey {
  let attributes: [String: Any] = [
    kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
    kSecAttrKeySizeInBits as String: 256,
    kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: false],
  ]
  var error: Unmanaged<CFError>?
  guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else { fatalError("no key") }
  return key
}

@main
struct DeviceKeyTests {
  static func main() throws {
    // 1. The SPKI is exactly what CryptoKit (and the server's node:crypto) call the DER public key.
    let key = ephemeralKey()
    let spkiB64 = try DeviceKeyStore.spkiBase64(of: key)
    let spki = Data(base64Encoded: spkiB64)!
    check(spki.count == 91, "SPKI is 91 bytes")
    var x963Error: Unmanaged<CFError>?
    let point = SecKeyCopyExternalRepresentation(SecKeyCopyPublicKey(key)!, &x963Error)! as Data
    let viaCryptoKit = try P256.Signing.PublicKey(x963Representation: point).derRepresentation
    check(spki == viaCryptoKit, "SPKI equals CryptoKit's derRepresentation")
    check(DeviceKeyMath.spki(fromX963: Data(repeating: 4, count: 64)) == nil, "short point refused")
    check(DeviceKeyMath.spki(fromX963: Data([0x02]) + Data(repeating: 1, count: 64)) == nil, "compressed or odd prefix refused")

    // 2. The signature is DER ECDSA-SHA256 over the message bytes and verifies with the exported public key.
    let message = Data("renoda-device-refresh-v1\nheader.payload.signature".utf8)
    let signatureB64 = try DeviceKeyStore.sign(message, with: key)
    let der = Data(base64Encoded: signatureB64)!
    check(der.first == 0x30 && der.count <= 72, "signature is a DER SEQUENCE")
    let publicKey = try P256.Signing.PublicKey(derRepresentation: spki)
    let parsed = try P256.Signing.ECDSASignature(derRepresentation: der)
    check(publicKey.isValidSignature(parsed, for: message), "signature verifies over the message")
    check(!publicKey.isValidSignature(parsed, for: Data("renoda-device-refresh-v1\nother".utf8)), "signature does not verify over another message")

    // 3. A store without a key says so (the app then refreshes unsigned and the server decides).
    let empty = DeviceKeyStore(tag: "app.renoda.device-key.host-test.\(UUID().uuidString)")
    do {
      _ = try empty.sign(message)
      check(false, "signing without a key throws")
    } catch is DeviceKeyError {
      // .noKey on a normal keychain; a sandboxed host keychain may answer another status. The type is what the module maps.
    } catch {
      check(false, "unexpected error type")
    }

    if failures > 0 { print("DeviceKeyTests: \(failures) failure(s)"); exit(1) }
    print("DeviceKeyTests: ok")
  }
}
