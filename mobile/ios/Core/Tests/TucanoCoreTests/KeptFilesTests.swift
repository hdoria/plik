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
}
