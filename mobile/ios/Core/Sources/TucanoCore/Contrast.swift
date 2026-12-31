import Foundation

/// Whether a small sign in white still reads on this color, as 0xRRGGBB: 3:1, the least for what isn't words. As Android's `Theme.ink`.
public func whiteReads(on color: UInt32) -> Bool {
    func light(_ shift: UInt32) -> Double {
        let c = Double((color >> shift) & 0xFF) / 255
        return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
    }
    return 1.05 / (0.2126 * light(16) + 0.7152 * light(8) + 0.0722 * light(0) + 0.05) >= 3
}
