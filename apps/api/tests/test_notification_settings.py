from test_owned_products import PASSWORD, browser, register


SETTINGS = "/profile/notification-settings"


def test_unread_badge_preference_is_persisted_and_account_scoped(browser):
    owner = register(browser, "viewer")
    shown = {"show_unread_update_badges": True}
    hidden = {"show_unread_update_badges": False}
    assert browser.get(SETTINGS, params={"session_id": owner}).json() == shown
    response = browser.patch(SETTINGS, json={"session_id": owner, **hidden})
    assert response.status_code == 200, response.text
    assert response.json() == hidden
    assert browser.post("/auth/logout").status_code == 204

    other = register(browser, "other")
    assert browser.get(SETTINGS, params={"session_id": other}).json() == shown
    assert browser.get(SETTINGS, params={"session_id": owner}).status_code == 403
    assert browser.patch(SETTINGS, json={"session_id": owner, **shown}).status_code == 403

    assert browser.post("/auth/login", json={"username": "viewer", "password": PASSWORD}).status_code == 200
    assert browser.get(SETTINGS, params={"session_id": owner}).json() == hidden
