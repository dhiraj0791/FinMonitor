"""Small Selenium helpers: find fields by their visible label, wait for text, scope to the open dialog."""

from selenium.common.exceptions import StaleElementReferenceException, TimeoutException
from selenium.webdriver.common.by import By
from selenium.webdriver.remote.webdriver import WebDriver
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import Select, WebDriverWait

WAIT = 15


def _q(text: str) -> str:
    """An XPath string literal for any text."""
    return "'" + text + "'" if "'" not in text else 'concat("' + text.replace('"', '", \'"\', "') + '")'


class Web:
    def __init__(self, driver: WebDriver, base: str):
        self.d, self.base = driver, base

    # ---- waiting
    def wait(self, cond, timeout=WAIT, message=""):
        return WebDriverWait(self.d, timeout, ignored_exceptions=(StaleElementReferenceException,)).until(cond, message)

    def text_present(self, text: str, timeout=WAIT) -> None:
        try:
            self.wait(lambda d: text in d.find_element(By.TAG_NAME, "body").text, timeout)
        except TimeoutException:
            raise AssertionError(f"text not shown: {text!r}. Page shows: {self.d.find_element(By.TAG_NAME, 'body').text[:400]!r}") from None

    def text_absent(self, text: str, timeout=WAIT) -> None:
        self.wait(lambda d: text not in d.find_element(By.TAG_NAME, "body").text, timeout, f"text still shown: {text!r}")

    def on_path(self, path: str, timeout=WAIT) -> None:
        self.wait(lambda d: d.current_url.split("?")[0].rstrip("/").endswith(path), timeout, f"not on {path}: {self.d.current_url}")

    # ---- scope: the open dialog if there is one, else the page
    def scope(self):
        dialogs = [e for e in self.d.find_elements(By.CSS_SELECTOR, "dialog[open]")]
        return dialogs[-1] if dialogs else self.d.find_element(By.TAG_NAME, "body")

    def field(self, label: str):
        xp = f".//label[.//span[normalize-space(.)={_q(label)}]]//*[self::input or self::select or self::textarea]"
        return self.wait(lambda d: self.scope().find_element(By.XPATH, xp), message=f"no field {label!r}")

    def fill(self, label: str, value: str) -> None:
        el = self.field(label)
        el.clear()
        el.send_keys(value)

    def choose(self, label: str, visible_text: str) -> None:
        Select(self.field(label)).select_by_visible_text(visible_text)

    def button(self, text: str):
        xp = f".//button[normalize-space(.)={_q(text)}]"
        return self.wait(lambda d: self.scope().find_element(By.XPATH, xp), message=f"no button {text!r}")

    def click(self, text: str) -> None:
        self.wait(lambda d: self._try_click(text))

    def _try_click(self, text: str) -> bool:
        b = self.button(text)
        if not b.is_enabled():
            return False
        b.click()
        return True

    def aria(self, label: str):
        return self.wait(lambda d: self.scope().find_element(By.CSS_SELECTOR, f"[aria-label={_q(label)}]"), message=f"no control {label!r}")

    def link(self, text: str) -> None:
        xp = f"//a[normalize-space(.)={_q(text)}]"
        self.wait(EC.element_to_be_clickable((By.XPATH, xp))).click()

    # ---- app
    def open(self, path: str) -> None:
        self.d.get(self.base + path)

    def sidebar(self, label: str) -> None:
        xp = f"//nav//a[normalize-space(.)={_q(label)}] | //aside//a[normalize-space(.)={_q(label)}]"
        self.wait(EC.element_to_be_clickable((By.XPATH, xp))).click()

    def logged_in(self) -> bool:
        return bool(self.d.execute_script("return !!localStorage.getItem('access_token');"))

    def login(self, who: str, password: str) -> None:
        self.open("/login")
        self.fill("Email or username", who)
        self.fill("Password", password)
        self.click("Sign in →")

    def ensure_logged_in(self, who: str, password: str) -> None:
        """Signed in as `who` (a session left by another test account is replaced)."""
        if getattr(self.d, "_who", None) == who and self.logged_in():
            self.open("/dashboard")
            self.on_path("/dashboard")
            return
        self.signed_out()
        self.login(who, password)
        self.on_path("/dashboard")
        self.d._who = who

    def signed_out(self) -> None:
        self.open("/login")
        self.d.execute_script("localStorage.clear()")

    def logout(self) -> None:
        self.user_menu("Log out")
        self.d._who = None

    def user_menu(self, item: str) -> None:
        # the profile button at the bottom of the sidebar opens the menu
        self.wait(lambda d: d.find_elements(By.CSS_SELECTOR, "aside nav a"), message="sidebar not shown")
        opener = self.d.find_element(By.CSS_SELECTOR, "aside button[aria-expanded]")
        opener.click()
        xp = f"//button[normalize-space(.)={_q(item)}] | //button[starts-with(normalize-space(.), {_q(item)})]"
        self.wait(EC.element_to_be_clickable((By.XPATH, xp))).click()

    def error_alert(self) -> str:
        return self.wait(lambda d: next((e.text for e in d.find_elements(By.CSS_SELECTOR, "[role=alert]") if e.text.strip()), None),
                         message="no error message shown")

    def row_with(self, text: str):
        xp = f"//tr[.//*[contains(normalize-space(.), {_q(text)})]]"
        return self.wait(lambda d: d.find_element(By.XPATH, xp), message=f"no table row with {text!r}")
