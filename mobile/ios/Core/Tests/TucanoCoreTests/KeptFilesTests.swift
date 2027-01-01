import Foundation
import Testing
@testable import TucanoCore

@Suite("What was brought of the files on the screens")
struct KeptFilesTests {
    @Test("goes with the file, and one that ends coming after it went, or was never there, is not kept")
    func goes() {
        var files = KeptFiles()
        files.only(["a", "b"])
        files.put("a", Data("A".utf8))
        files.put("b", Data("B".utf8))
        files.only(["b", "c"])
        files.put("a", Data("late".utf8))
        files.put("x", Data("X".utf8))
        #expect(["a", "b", "c", "x"].map { files[$0] } == [nil, Data("B".utf8), nil, nil])
        files.only(["a", "b"])
        #expect(files["a"] == nil) // back, it is brought again
        files.only([])
        #expect(files["b"] == nil)
    }

    @Test("within what they may weigh together, the ones used last stay")
    func weighs() {
        var files = KeptFiles(most: 5)
        files.only(["a", "b", "c", "d"])
        func kept() -> [String?] { ["a", "b", "c", "d"].map { files[$0].map { String(decoding: $0, as: UTF8.self) } } }
        files.put("a", Data("AA".utf8))
        files.put("b", Data("BB".utf8))
        _ = files.use("a")
        files.put("c", Data("CC".utf8))
        #expect(kept() == ["AA", nil, "CC", nil])
        files.put("c", Data("C".utf8))
        files.put("b", Data("BB".utf8))
        #expect(kept() == ["AA", "BB", "C", nil])
        files.put("d", Data("too much for the rest".utf8))
        #expect(kept() == [nil, nil, nil, "too much for the rest"])
        files.only(["a", "b"])
        files.put("a", Data("AA".utf8))
        files.put("b", Data("BBB".utf8))
        #expect(kept() == ["AA", "BBB", nil, nil])
    }
}
