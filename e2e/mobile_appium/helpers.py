"""Appium helpers. React Native maps testID -> resource-id and accessibilityLabel -> content-desc on Android."""

from appium.webdriver.common.appiumby import AppiumBy
from selenium.common.exceptions import StaleElementReferenceException, TimeoutException
from selenium.webdriver.support.ui import WebDriverWait

WAIT = 25


class App:
    def __init__(self, driver):
        self.d = driver

    def wait(self, cond, timeout=WAIT, message=""):
        return WebDriverWait(self.d, timeout, ignored_exceptions=(StaleElementReferenceException,)).until(cond, message)

    def _find(self, by, value):
        return lambda d: next(iter(d.find_elements(by, value)), None)

    def by_id(self, test_id: str):
        return self.wait(self._find(AppiumBy.XPATH, f"//*[@resource-id='{test_id}']"), message=f"no element with testID {test_id!r}")

    def by_label(self, label: str):
        return self.wait(self._find(AppiumBy.ACCESSIBILITY_ID, label), message=f"no element labelled {label!r}")

    def by_text(self, text: str):
        return self.wait(self._find(AppiumBy.ANDROID_UIAUTOMATOR, f'new UiSelector().text("{text}")'), message=f"no element with text {text!r}")

    def has_text(self, text: str, timeout=WAIT) -> bool:
        try:
            self.wait(self._find(AppiumBy.ANDROID_UIAUTOMATOR, f'new UiSelector().textContains("{text}")'), timeout)
            return True
        except TimeoutException:
            return False

    def see(self, text: str, timeout=WAIT) -> None:
        assert self.has_text(text, timeout), f"text not shown: {text!r}"

    def tap_text(self, text: str) -> None:
        self.by_text(text).click()

    def tap_id(self, test_id: str) -> None:
        self.by_id(test_id).click()

    def type(self, label: str, value: str) -> None:
        el = self.by_label(label)
        el.click()
        el.clear()
        el.send_keys(value)
        try:
            self.d.hide_keyboard()
        except Exception:
            pass

    def sign_in(self, who: str, password: str) -> None:
        self.see("Welcome back")
        self.type("Email or username", who)
        self.type("Password", password)
        self.tap_text("Sign in")

    def scroll_to_text(self, text: str):
        sel = f'new UiScrollable(new UiSelector().scrollable(true)).scrollIntoView(new UiSelector().text("{text}"))'
        return self.d.find_element(AppiumBy.ANDROID_UIAUTOMATOR, sel)
