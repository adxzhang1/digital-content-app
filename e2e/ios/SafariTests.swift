import XCTest

@MainActor
final class SafariTests: XCTestCase {
    private let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    private let device = XCUIDevice.shared

    private func openSafari(link: String = "Orbit Original") {
        continueAfterFailure = false
        device.orientation = .portrait
        safari.activate()
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 10))
        XCTAssertTrue(safari.links[link].firstMatch.waitForExistence(timeout: 15))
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

        // Safari's accessibility tree can be ready while iOS is still rotating
        // the portrait Settings window away. Let the system transition finish
        // before the next screen capture or tap, even when a video is playing.
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 1))
        XCTAssertEqual(safari.state, .runningForeground)
        XCTAssertNotEqual(settings.state, .runningForeground)
    }

    private func checkAboveKeyboard(_ controls: XCUIElement...) {
        let keyboard = safari.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        // The QuickType strip and form toolbar are outside the key grid.
        let done = safari.buttons["Done"].firstMatch
        let limit = done.waitForExistence(timeout: 2) ? min(done.frame.minY, keyboard.frame.minY) : keyboard.frame.minY
        for control in controls {
            XCTAssertTrue(control.isHittable, control.label)
            XCTAssertGreaterThanOrEqual(control.frame.minY, safari.frame.minY)
            XCTAssertLessThanOrEqual(control.frame.maxY, limit + 1, control.label)
        }
    }

    private func checkGallery(_ name: String) -> [String] {
        let article = safari.otherElements.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Post by Mia Reyes")
        ).firstMatch
        XCTAssertTrue(article.waitForExistence(timeout: 5))
        capture(name)

        // A returning guest may have already liked or saved this Original.
        // Verify the accessible name and pressed state without toggling either.
        func reaction(off: String, on: String) -> XCUIElement {
            let control = article.switches.matching(
                NSPredicate(format: "label == %@ OR label == %@", off, on)
            ).firstMatch
            XCTAssertTrue(control.waitForExistence(timeout: 5), off)
            XCTAssertEqual(control.value as? String, control.label == on ? "1" : "0")
            return control
        }
        let like = reaction(off: "Like post", on: "Unlike post")
        let save = reaction(off: "Save post", on: "Remove from saved")

        // A short landscape viewport used to crop the first action and expose the next post.
        let bounds = article.frame.insetBy(dx: -1, dy: -1)
        for action in [
            like, article.buttons["Guest notes"], save, article.buttons["Share post"],
            article.buttons["More options"],
        ] {
            XCTAssertTrue(action.isHittable, action.label)
            XCTAssertTrue(bounds.contains(action.frame), "\(action.label) \(action.frame) outside \(bounds)")
        }
        return [like.label, save.label]
    }

    private func checkPhotoSelection() {
        let post = safari.otherElements.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Post by Mia Reyes")
        ).firstMatch
        let gallery = post.otherElements["Photo set"].firstMatch
        XCTAssertTrue(gallery.waitForExistence(timeout: 5))

        func check(_ number: Int, _ name: String) {
            let position = post.staticTexts["Photo \(number) of 3"].firstMatch
            XCTAssertTrue(position.waitForExistence(timeout: 5), name)
            capture(name)
        }
        func swipe(from: CGFloat, to: CGFloat) {
            // Start inside the carousel to avoid Safari's edge navigation.
            let start = gallery.coordinate(withNormalizedOffset: CGVector(dx: from, dy: 0.5))
            let end = gallery.coordinate(withNormalizedOffset: CGVector(dx: to, dy: 0.5))
            start.press(forDuration: 0.08, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.2)
        }

        swipe(from: 0.8, to: 0.2)
        check(2, "Second photo")
        device.orientation = .landscapeLeft
        check(2, "Second photo in landscape")
        device.orientation = .portrait
        check(2, "Second photo restored")
        switchApps()
        check(2, "Second photo after switching apps")
        swipe(from: 0.2, to: 0.8)
        check(1, "First photo restored")
    }

    func testGallery() {
        openSafari()
        defer { device.orientation = .portrait }
        XCTAssertLessThan(safari.frame.width, safari.frame.height)
        let initial = checkGallery("Portrait")
        device.orientation = .landscapeLeft
        XCTAssertGreaterThan(safari.frame.width, safari.frame.height)
        XCTAssertEqual(checkGallery("Landscape"), initial)
        device.orientation = .portrait
        XCTAssertLessThan(safari.frame.width, safari.frame.height)
        XCTAssertEqual(checkGallery("Restored"), initial)
        switchApps()
        XCTAssertEqual(checkGallery("After switching apps"), initial)
        checkPhotoSelection()

        // Safari can obscure the composer if the portrait keyboard stays up in landscape.
        safari.buttons["Guest notes"].tap()
        let guestScope = safari.staticTexts["Anyone using this browser while signed out can read these notes."]
        XCTAssertTrue(guestScope.firstMatch.waitForExistence(timeout: 5))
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
        defer { device.orientation = .portrait }
        checkVideo(playing: true, "Autoplay")
        switchApps()
        checkVideo(playing: true, "Resumed")
        safari.buttons["Pause clip"].tap()
        checkVideo(playing: false, "User paused")
        switchApps()
        checkVideo(playing: false, "Still paused")
        safari.buttons["Play clip"].tap()
        checkVideo(playing: true, "Playing again")

        device.orientation = .landscapeLeft
        checkVideo(playing: true, "Playing in landscape")
        safari.buttons["Pause clip"].tap()
        checkVideo(playing: false, "Paused in landscape")
        switchApps()
        checkVideo(playing: false, "Paused after landscape switch")
        safari.buttons["Play clip"].tap()
        checkVideo(playing: true, "Playing again in landscape")
        switchApps()
        checkVideo(playing: true, "Resumed after landscape switch")
    }

    func testExplore() {
        openSafari(link: "Creators")
        defer { device.orientation = .portrait }
        let logo = safari.links["Orbit home"].firstMatch
        let portrait = logo.frame
        let search = safari.textFields["Search creators and posts"].firstMatch
        let keyboard = safari.keyboards.firstMatch
        let hint = safari.staticTexts.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Rotate to portrait")
        ).firstMatch
        device.orientation = .landscapeLeft
        XCTAssertTrue(search.wait(for: \.isHittable, toEqual: true, timeout: 5))
        capture("Search landscape")
        search.tap()
        // With Safari tabs visible the keyboard can leave less than one
        // line. The app must dismiss it with guidance or show the field.
        let needsPortrait = hint.waitForExistence(timeout: 2)
        if needsPortrait {
            XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5))
            XCTAssertTrue(hint.isHittable)
            capture("Landscape typing guidance")
            XCTAssertFalse(search.frame.intersects(hint.frame), "The hint covered the search field")
        } else {
            XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
            XCTAssertTrue(search.isHittable)
            XCTAssertLessThanOrEqual(search.frame.maxY, keyboard.frame.minY + 1)
            if logo.exists { XCTAssertGreaterThanOrEqual(search.frame.minY, logo.frame.maxY) }
            capture("Landscape search focused")
            search.typeText("miareyes\n")
            XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5))
        }

        device.orientation = .portrait
        // Safari's focus zoom used to persist after rotation, clipping the
        // left edge and bottom navigation. Check scale as well as position.
        XCTAssertTrue(logo.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertEqual(logo.frame.minX, portrait.minX, accuracy: 2)
        XCTAssertEqual(logo.frame.width, portrait.width, accuracy: 2)
        if needsPortrait {
            search.tap()
            search.typeText("miareyes\n")
            XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5))
        }
        let result = safari.links.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Mia Reyes @miareyes")
        ).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 8))
        XCTAssertEqual(search.value as? String, "miareyes")
        capture("Search results")
        result.tap()
        XCTAssertTrue(safari.links["Orbit Original"].firstMatch.waitForExistence(timeout: 8))
        capture("Original gallery")
    }

    func testGuestOrbit() {
        openSafari(link: "Orbit home")
        defer { device.orientation = .portrait }
        let web = safari.webViews.firstMatch
        let newOrbit = web.buttons["New orbit"].firstMatch
        XCTAssertTrue(newOrbit.waitForExistence(timeout: 8))
        newOrbit.tap()
        let name = web.textFields["Orbit name"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        name.tap()
        name.typeText("Camera club\n")
        XCTAssertTrue(safari.keyboards.firstMatch.waitForNonExistence(timeout: 5))

        func artist(_ handle: String) -> XCUIElement {
            web.switches.matching(NSPredicate(format: "label CONTAINS %@", handle)).firstMatch
        }
        let mia = artist("@miareyes")
        let miles = artist("@mileswest")
        XCTAssertTrue(miles.wait(for: \.isHittable, toEqual: true, timeout: 5))
        let nextRow = miles.frame.midY
        mia.tap()
        XCTAssertEqual(miles.frame.midY, nextRow, accuracy: 2)
        miles.tap()
        XCTAssertEqual(mia.value as? String, "1")
        XCTAssertEqual(miles.value as? String, "1")
        capture("Two selections without moving the next row")

        let search = web.searchFields["Find creators"].firstMatch
        search.tap()
        search.typeText("sofia")
        let sofia = artist("@sofiarossi")
        let create = web.buttons["Create orbit"].firstMatch
        XCTAssertTrue(sofia.wait(for: \.isHittable, toEqual: true, timeout: 5))
        checkAboveKeyboard(search, sofia, create)
        sofia.tap()
        XCTAssertEqual(sofia.value as? String, "1")
        let clear = web.buttons["Clear creator search"].firstMatch
        XCTAssertTrue(clear.isHittable)
        clear.tap()
        XCTAssertTrue(mia.waitForExistence(timeout: 5))
        XCTAssertFalse(clear.exists)
        checkAboveKeyboard(search, create)
        capture("Creator search above the keyboard")
        device.orientation = .landscapeLeft
        switchApps()
        XCTAssertEqual(name.value as? String, "Camera club")
        XCTAssertTrue(safari.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertTrue(search.wait(for: \.isHittable, toEqual: true, timeout: 5))
        capture("Orbit after rotating and switching apps")
        XCTAssertTrue(name.isHittable)
        XCTAssertTrue(create.isHittable)
        device.orientation = .portrait
        XCTAssertFalse(safari.keyboards.firstMatch.exists)
        XCTAssertTrue(create.wait(for: \.isHittable, toEqual: true, timeout: 5))
        create.tap()
        let edit = web.buttons["Edit Camera club"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        capture("Saved guest orbit")
        edit.tap()
        let save = web.buttons["Save changes"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        XCTAssertFalse(save.isEnabled)
        let removeSofia = web.buttons["Remove Sofia Rossi"].firstMatch
        XCTAssertTrue(removeSofia.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertTrue(web.buttons["Close edit orbit"].firstMatch.isHittable)
        capture("Reopened guest orbit")
        web.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
    }

    private func fixtureLogin(moderator: Bool = false) {
        // The isolated loopback fixture serves a different entry link for each role.
        let start = moderator ? "Sign in to local moderator fixture" : "Sign in to local Orbit fixture"
        openSafari(link: start)
        safari.links[start].tap()
        let email = safari.textFields["Email address"]
        let password = safari.secureTextFields["Password"]
        XCTAssertTrue(email.waitForExistence(timeout: 8))
        capture("Sign in")
        email.tap()
        email.typeText("reviewer@example.test")
        password.tap()
        password.typeText("fixture-12345\n")
        let dismiss = safari.alerts["Save Password?"].buttons["Not Now"]
        if dismiss.waitForExistence(timeout: 3) { dismiss.tap() }
        XCTAssertTrue(safari.staticTexts["Orbit Reviewer"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(safari.staticTexts["After sunset"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(safari.buttons["Edit profile"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(safari.buttons["Reload profile"].exists)
        capture("Creator Studio")
    }

    private func checkProfileEditor() {
        let web = safari.webViews.firstMatch
        let edit = web.buttons["Edit profile"].firstMatch
        edit.tap()
        let bio = web.textViews.firstMatch
        let save = web.buttons["Save"].firstMatch
        XCTAssertTrue(bio.waitForExistence(timeout: 5))
        XCTAssertEqual(bio.value as? String, "A local creator")
        XCTAssertFalse(save.isEnabled)
        bio.tap()
        bio.typeText("Sketches")
        let changed = bio.value as? String
        XCTAssertTrue(changed?.contains("Sketches") == true)
        device.orientation = .landscapeRight
        XCTAssertTrue(safari.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertEqual(bio.value as? String, changed)
        let close = web.buttons["Close edit profile"].firstMatch
        XCTAssertTrue(close.wait(for: \.isHittable, toEqual: true, timeout: 5))
        capture("Profile bio in landscape")
        device.orientation = .portrait
        XCTAssertTrue(save.isEnabled)
        close.tap()
        let discard = safari.buttons["OK"].firstMatch
        XCTAssertTrue(discard.waitForExistence(timeout: 5))
        discard.tap()
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        edit.tap()
        XCTAssertTrue(bio.waitForExistence(timeout: 5))
        XCTAssertEqual(bio.value as? String, "A local creator")
        XCTAssertFalse(save.isEnabled)
        close.tap()
    }

    func testCreator() {
        fixtureLogin()
        defer { device.orientation = .portrait }
        checkProfileEditor()
        safari.buttons["New post"].firstMatch.tap()
        let caption = safari.webViews.firstMatch.textViews.firstMatch
        XCTAssertTrue(caption.waitForExistence(timeout: 5))
        caption.tap()
        caption.typeText("Unexpected rain")
        XCTAssertTrue(safari.keyboards.firstMatch.waitForExistence(timeout: 3))
        switchApps()
        XCTAssertTrue(caption.waitForExistence(timeout: 5))
        XCTAssertEqual(caption.value as? String, "Unexpected rain")
        capture("Draft after switching apps")
        device.orientation = .landscapeLeft
        XCTAssertTrue(safari.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertGreaterThan(safari.frame.width, safari.frame.height)
        capture("Landscape composer")
        let close = safari.buttons["Close new post"].firstMatch
        XCTAssertTrue(close.isHittable)
        XCTAssertGreaterThanOrEqual(close.frame.minY, 0)
        device.orientation = .portrait
        XCTAssertEqual(caption.value as? String, "Unexpected rain")

        let addPreview = safari.buttons["Add public preview"].firstMatch
        let preview = safari.textFields["Public preview"].firstMatch
        let save = safari.buttons["Save draft"].firstMatch
        reveal(addPreview, above: save)
        addPreview.tap()
        XCTAssertTrue(preview.waitForExistence(timeout: 5))
        reveal(preview, above: save)
        preview.tap()
        preview.typeText("A city in spring")
        checkAboveKeyboard(preview)
        switchApps()
        XCTAssertTrue(preview.waitForExistence(timeout: 5))
        XCTAssertEqual(preview.value as? String, "A city in spring")
        // Return in the single-line public introduction must only dismiss the keyboard.
        preview.typeText("\n")
        XCTAssertTrue(safari.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertTrue(preview.exists)
        XCTAssertTrue(safari.buttons["Review post"].firstMatch.exists)
        capture("Public preview")
        save.tap()

        let draft = safari.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Unexpected rain")).firstMatch
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        draft.tap()
        XCTAssertTrue(caption.waitForExistence(timeout: 5))
        XCTAssertEqual(caption.value as? String, "Unexpected rain")
        XCTAssertEqual(preview.value as? String, "A city in spring")
        safari.switches["Public"].tap()
        XCTAssertTrue(preview.waitForNonExistence(timeout: 3))
        XCTAssertTrue(safari.buttons["Publish"].firstMatch.exists)
        caption.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.2)).tap()
        caption.typeText(" again")
        safari.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(safari.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        safari.buttons["Save draft"].tap()
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        XCTAssertTrue(draft.label.contains("again"))
        XCTAssertTrue(draft.label.contains("Public"))
        capture("Updated draft")

        safari.switches["Insights"].tap()
        XCTAssertTrue(safari.staticTexts["Interactions"].firstMatch.waitForExistence(timeout: 5))
        capture("Insights")
        safari.links["Activity"].firstMatch.tap()
        XCTAssertTrue(safari.links["View post liked by @sunset"].waitForExistence(timeout: 5))
        capture("Activity")
        safari.links["Saved"].firstMatch.tap()
        let saved = safari.links["Open post by @sunset – Saved landscape"]
        XCTAssertTrue(saved.waitForExistence(timeout: 5))
        capture("Account saves")

        checkSupportAndSignOut()
        safari.links["Saved"].firstMatch.tap()
        XCTAssertTrue(safari.links["Browse posts"].waitForExistence(timeout: 5))
        XCTAssertFalse(saved.exists)
        capture("Signed out")
    }

    func testProfileComment() {
        fixtureLogin()
        defer { device.orientation = .portrait }
        safari.links["Saved"].firstMatch.tap()
        let web = safari.webViews.firstMatch
        let saved = web.links["Open post by @sunset – Saved landscape"].firstMatch
        let list = web.switches["List view"].firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 5))
        list.tap()
        XCTAssertEqual(list.value as? String, "1")
        saved.tap()

        let comments = web.buttons["Comments"].firstMatch
        let draft = web.textFields["Add a comment"].firstMatch
        let close = web.buttons["Close"].firstMatch
        let send = web.buttons["Post comment"].firstMatch
        let reply = web.staticTexts["An early start!"].firstMatch
        let text = "I love the light"
        XCTAssertTrue(comments.waitForExistence(timeout: 8))
        comments.tap()
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
        draft.tap()
        draft.typeText(text)
        checkAboveKeyboard(draft, send)
        XCTAssertTrue(send.isEnabled)
        capture("Typing on the first post")
        device.orientation = .landscapeLeft
        XCTAssertTrue(safari.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertEqual(draft.value as? String, text)
        XCTAssertTrue(reply.exists)
        switchApps()
        XCTAssertEqual(draft.value as? String, text)
        capture("Same thread after rotating and switching apps")
        close.tap()

        // Compact Safari exposes this dialog trigger as a generic element.
        let expand = web.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@", "Read full caption")
        ).firstMatch
        XCTAssertTrue(expand.wait(for: \.isHittable, toEqual: true, timeout: 5))
        expand.tap()
        let full = web.otherElements.matching(NSPredicate(format: "label BEGINSWITH %@", "Full caption")).firstMatch
        XCTAssertTrue(full.waitForExistence(timeout: 5))
        XCTAssertTrue(full.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", "my favorite.")).firstMatch.exists)
        capture("Full caption in landscape")
        web.buttons["Close caption"].firstMatch.tap()
        device.orientation = .portrait
        comments.tap()
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
        XCTAssertEqual(draft.value as? String, text)
        close.tap()

        // Dismissing the sheet keeps this post's text. A real feed swipe
        // must change both the discussion and the unsent text together.
        let start = safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.60))
        let end = safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.21))
        start.press(forDuration: 0.1, thenDragTo: end, withVelocity: .default, thenHoldForDuration: 0.1)
        XCTAssertTrue(web.staticTexts["The next landscape"].firstMatch.wait(for: \.isHittable, toEqual: true, timeout: 5))
        comments.tap()
        XCTAssertTrue(web.staticTexts["No comments yet"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertNotEqual(draft.value as? String, text)
        XCTAssertFalse(send.isEnabled)
        capture("No draft on the next post")
        close.tap()
        web.buttons["Close post"].firstMatch.tap()
        XCTAssertTrue(saved.waitForExistence(timeout: 5))
        XCTAssertEqual(list.value as? String, "1")
        capture("Restored Saved list")
        moreMenu.tap()
        safari.buttons["Sign out"].tap()
        XCTAssertTrue(safari.links["Spotlight"].firstMatch.waitForExistence(timeout: 5))
    }

    func testActivityNotices() {
        fixtureLogin()
        safari.links["Activity"].firstMatch.tap()
        let like = safari.links["View post liked by @sunset"].firstMatch
        let reference = safari.staticTexts["0193eeda-036f-7048-82ab-4f927c129aba"].firstMatch
        XCTAssertTrue(like.waitForExistence(timeout: 5))
        XCTAssertTrue(safari.staticTexts["Post hidden"].firstMatch.exists)
        XCTAssertTrue(safari.staticTexts["Rights violation"].firstMatch.exists)
        XCTAssertFalse(reference.exists)
        capture("Mixed activity")

        safari.switches["Notices"].firstMatch.tap()
        XCTAssertTrue(like.waitForNonExistence(timeout: 5))
        safari.buttons["Case details"].firstMatch.tap()
        XCTAssertTrue(reference.waitForExistence(timeout: 5))
        XCTAssertTrue(safari.staticTexts["0193eb78-1175-7953-859c-57312804213a"].firstMatch.exists)
        let appeal = safari.links["Appeal decision"].firstMatch
        reveal(appeal, above: moreMenu)
        capture("Case details")
        appeal.tap()
        let title = safari.staticTexts["Moderation appeal"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        XCTAssertFalse(reference.exists)
        let send = safari.buttons["Send request"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        XCTAssertFalse(send.isEnabled)
        capture("Appeal form")

        let draft = safari.webViews.firstMatch.textViews.firstMatch
        XCTAssertEqual(draft.value as? String, "")
        let insert = safari.buttons["Insert case ID"].firstMatch
        XCTAssertTrue(insert.waitForExistence(timeout: 5))
        reveal(insert, above: moreMenu)
        // Returning from Safari's address bar refreshes the inbox. The
        // first tap should still edit the draft while that read is in flight.
        checkAppealAddress()
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        insert.tap()
        XCTAssertTrue(insert.waitForNonExistence(timeout: 5))
        XCTAssertEqual(draft.value as? String, "Case ID 0193eeda-036f-7048-82ab-4f927c129aba\n")
        capture("Opt-in appeal reference")
        if safari.keyboards.firstMatch.exists {
            safari.buttons["Done"].firstMatch.tap()
            XCTAssertTrue(safari.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        }

        checkAppealAddress()
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        moreMenu.tap()
        safari.buttons["Sign out"].tap()
        XCTAssertTrue(safari.links["Spotlight"].firstMatch.waitForExistence(timeout: 5))
    }

    private func checkAppealAddress() {
        // The collapsed address only shows the host. Inspect the actual destination
        // without copying anything to the shared clipboard or submitting a request.
        let bar = safari.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@ OR identifier == %@", "Address", "TabBarItemTitle")
        ).firstMatch
        XCTAssertTrue(bar.waitForExistence(timeout: 5))
        bar.tap()
        let local = NSPredicate(format: "value CONTAINS %@", "127.0.0.1:")
        let editor = safari.textViews.matching(local).firstMatch
        let address = editor.waitForExistence(timeout: 3) ? editor : safari.textFields.matching(local).firstMatch
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        let url = address.value as? String
        let expected = #"^(http://)?127\.0\.0\.1:[0-9]+/help/\?category=APPEAL$"#
        XCTAssertNotNil(url?.range(of: expected, options: .regularExpression))
        let close = safari.buttons["CancelBarItemButton"].firstMatch
        (close.exists ? close : safari.buttons["Cancel"].firstMatch).tap()
    }

    private func reveal(_ control: XCUIElement, above bar: XCUIElement) {
        // Safari can report a control as hittable behind fixed navigation or a sticky footer.
        if control.frame.midY >= bar.frame.minY {
            let start = safari.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.68))
            let end = safari.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.40))
            start.press(forDuration: 0.1, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.3)
        }
    }

    private var moreMenu: XCUIElement {
        // Safari exposes the expandable menu trigger as "Other" on some iOS versions.
        safari.webViews.firstMatch.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", "More")).firstMatch
    }

    private func checkSupportAndSignOut() {
        let menu = moreMenu
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        let help = safari.links["Help & support"].firstMatch
        menu.tap()
        XCTAssertFalse(safari.links["Moderation"].firstMatch.exists)
        help.tap()
        let request = safari.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Safety and privacy")).firstMatch
        XCTAssertTrue(request.waitForExistence(timeout: 5))
        request.tap()
        let reply = safari.staticTexts["Private fixture reply"].firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
        capture("Private support")
        let message = safari.webViews.firstMatch.textViews.firstMatch
        reveal(message, above: menu)
        XCTAssertTrue(message.wait(for: \.isHittable, toEqual: true, timeout: 5))
        message.tap()
        XCTAssertTrue(safari.keyboards.firstMatch.waitForExistence(timeout: 3))
        message.typeText("Unsent follow-up")
        switchApps()
        device.orientation = .landscapeRight
        XCTAssertTrue(safari.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertEqual(message.value as? String, "Unsent follow-up")
        capture("Landscape support")
        device.orientation = .portrait
        XCTAssertEqual(message.value as? String, "Unsent follow-up")

        // Cancel a route change without staging a browser history trap or
        // posting the text. Sign-out must still clear the private conversation.
        safari.links["Activity"].firstMatch.tap()
        let cancel = safari.buttons["Cancel"].firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        capture("Confirm leaving an unsent follow-up")
        cancel.tap()
        XCTAssertTrue(message.waitForExistence(timeout: 5))
        XCTAssertEqual(message.value as? String, "Unsent follow-up")
        menu.tap()
        safari.buttons["Sign out"].tap()
        XCTAssertTrue(safari.links["Spotlight"].firstMatch.waitForExistence(timeout: 5))
        // Revisit the same private URL via Safari history after ending the session.
        safari.buttons["Back"].firstMatch.tap()
        XCTAssertTrue(safari.links["Sign in for support"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(safari.staticTexts["Safety and privacy"].firstMatch.exists)
        XCTAssertFalse(reply.exists)
        XCTAssertFalse(message.exists)
        capture("Guest support")
    }

    func testModeration() {
        fixtureLogin(moderator: true)
        defer { device.orientation = .portrait }
        moreMenu.tap()
        let moderation = safari.links["Moderation"].firstMatch
        XCTAssertTrue(moderation.waitForExistence(timeout: 5))
        moderation.tap()

        let report = safari.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Review comment")).firstMatch
        let comment = safari.staticTexts["Private fixture comment"].firstMatch
        XCTAssertTrue(report.waitForExistence(timeout: 8))
        XCTAssertFalse(comment.exists)
        reveal(report, above: moreMenu)
        capture("Moderation queue")
        report.tap()
        XCTAssertTrue(comment.waitForExistence(timeout: 5))
        XCTAssertTrue(safari.buttons["Remove comment"].firstMatch.exists)
        capture("Comment review")

        device.orientation = .landscapeLeft
        XCTAssertGreaterThan(safari.frame.width, safari.frame.height)
        XCTAssertTrue(comment.waitForExistence(timeout: 5))
        let dismiss = safari.buttons["Dismiss report"].firstMatch
        if !dismiss.isHittable || dismiss.frame.maxY > safari.frame.maxY - 18 {
            safari.swipeUp()
        }
        XCTAssertTrue(dismiss.isHittable)
        XCTAssertTrue(safari.frame.contains(comment.frame))
        capture("Landscape review")
        let cancel = safari.buttons["Cancel"].firstMatch
        let confirm = safari.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] %@", "Confirm")).firstMatch
        func cancelDismissal(_ name: String) {
            XCTAssertTrue(dismiss.waitForExistence(timeout: 5))
            XCTAssertTrue(dismiss.isHittable)
            dismiss.tap()
            XCTAssertTrue(cancel.waitForExistence(timeout: 5))
            XCTAssertTrue(confirm.exists)
            XCTAssertFalse(confirm.isEnabled)
            XCTAssertTrue(cancel.isHittable)
            capture(name)
            cancel.tap()
            XCTAssertTrue(confirm.waitForNonExistence(timeout: 5))
            XCTAssertTrue(comment.exists)
        }
        cancelDismissal("Landscape confirmation")
        device.orientation = .portrait
        cancelDismissal("Dismissal confirmation")

        switchApps()
        XCTAssertTrue(report.waitForExistence(timeout: 8))
        XCTAssertFalse(comment.exists)
        capture("Moderation after switching apps")
        moreMenu.tap()
        safari.buttons["Sign out"].tap()
        XCTAssertTrue(safari.links["Spotlight"].firstMatch.waitForExistence(timeout: 5))
        safari.buttons["Back"].firstMatch.tap()
        let guest = safari.links.matching(NSPredicate(format: "label BEGINSWITH[c] %@", "Sign in")).firstMatch
        XCTAssertTrue(guest.waitForExistence(timeout: 8))
        XCTAssertFalse(report.exists)
        XCTAssertFalse(comment.exists)
        capture("Moderation signed out")
    }
}
