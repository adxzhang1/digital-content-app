import XCTest

@MainActor
final class SafariTests: XCTestCase {
    private let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    private let device = XCUIDevice.shared

    private func openSafari() {
        continueAfterFailure = false
        device.orientation = .portrait
        safari.activate()
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 10))
        XCTAssertTrue(safari.links["Orbit Original"].firstMatch.waitForExistence(timeout: 15))
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func switchApps() {
        device.press(.home)
        let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        settings.activate()
        XCTAssertTrue(settings.wait(for: .runningForeground, timeout: 5))
        let backgrounded = safari.wait(for: .runningBackground, timeout: 2)
            || safari.wait(for: .runningBackgroundSuspended, timeout: 3)
        XCTAssertTrue(backgrounded)
        safari.activate()
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 5))
    }

    private func checkGallery(_ name: String) {
        let article = safari.otherElements.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Post by Mia Reyes")
        ).firstMatch
        XCTAssertTrue(article.waitForExistence(timeout: 5))
        capture(name)

        // A short landscape viewport used to crop the first action and expose the next post.
        let bounds = article.frame.insetBy(dx: -1, dy: -1)
        for action in [
            safari.switches["Like post"], safari.buttons["Private notes"],
            safari.switches["Save post"], safari.buttons["Share post"],
            safari.buttons["More options"],
        ] {
            XCTAssertTrue(action.isHittable, action.label)
            XCTAssertTrue(bounds.contains(action.frame), "\(action.label) \(action.frame) outside \(bounds)")
        }
    }

    func testGallery() {
        openSafari()
        defer { device.orientation = .portrait }
        XCTAssertLessThan(safari.frame.width, safari.frame.height)
        checkGallery("Portrait")
        device.orientation = .landscapeLeft
        XCTAssertGreaterThan(safari.frame.width, safari.frame.height)
        checkGallery("Landscape")
        device.orientation = .portrait
        XCTAssertLessThan(safari.frame.width, safari.frame.height)
        checkGallery("Restored")
        switchApps()
        checkGallery("After switching apps")

        // Safari can obscure the composer if the portrait keyboard stays up in landscape.
        safari.buttons["Private notes"].tap()
        let draft = safari.textFields["Add a note"].firstMatch
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        draft.tap()
        draft.typeText("Draft")
        XCTAssertTrue(safari.keyboards.firstMatch.waitForExistence(timeout: 3))
        device.orientation = .landscapeLeft
        XCTAssertTrue(safari.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertTrue(draft.isHittable)
        XCTAssertEqual(draft.value as? String, "Draft")
        capture("Keyboard dismissed with draft intact")
    }

    private func checkVideo(playing: Bool, _ name: String) {
        let control = safari.buttons[playing ? "Pause clip" : "Play clip"].firstMatch
        XCTAssertTrue(control.waitForExistence(timeout: 8), name)
        XCTAssertTrue(control.isHittable)
        capture(name)
    }

    func testVideo() {
        openSafari()
        checkVideo(playing: true, "Autoplay")
        switchApps()
        checkVideo(playing: true, "Resumed")
        safari.buttons["Pause clip"].tap()
        checkVideo(playing: false, "User paused")
        switchApps()
        checkVideo(playing: false, "Still paused")
        safari.buttons["Play clip"].tap()
        checkVideo(playing: true, "Playing again")
    }
}
