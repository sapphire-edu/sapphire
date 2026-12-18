"""Check that the packaged product page is a complete, self-contained site.

A broken asset path here would be a 404 on the live host, and GitHub Pages has no server config to
fall back on, so packaging fails the build rather than shipping a page with a hole in it.
"""

from html import unescape
import re
import tempfile
import unittest
from pathlib import Path

from package_product import csp_for, package


class PackageProductTest(unittest.TestCase):
    def build(self, cname=None):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        destination = Path(temporary.name) / "site"
        package(destination, cname)
        return destination

    def test_pages_and_assets_are_complete(self):
        site = self.build("sapphire.neonxsl.dev")
        self.assertEqual((site / "CNAME").read_text(encoding="utf-8"), "sapphire.neonxsl.dev\n")
        home = (site / "index.html").read_text(encoding="utf-8")
        self.assertEqual(home, (site / "product.html").read_text(encoding="utf-8"))
        self.assertTrue((site / "404.html").is_file())
        for asset in ("css/product.css", "css/vendor/webfonts.css", "js/product.js",
                      "css/vendor/fonts/space-grotesk-latin.woff2", "docs/screenshots/dashboard-dark.webp"):
            self.assertTrue((site / asset).is_file(), asset)

    def test_policy_is_a_meta_tag_that_cannot_run_inline_script(self):
        site = self.build()
        for name in ("index.html", "404.html"):
            page = (site / name).read_text(encoding="utf-8")
            meta = [unescape(text) for text in re.findall(
                r'<meta http-equiv="Content-Security-Policy" content="([^"]*)" />', page)]
            self.assertEqual(meta, [csp_for()], name)
            self.assertNotIn("frame-ancestors", meta[0])
        script_src = csp_for().split("script-src")[1].split(";")[0].split()
        self.assertEqual(script_src, ["'self'", "https://static.cloudflareinsights.com"])

    def test_every_reference_is_versioned_and_resolves(self):
        site = self.build()
        page = (site / "index.html").read_text(encoding="utf-8")
        for attribute, reference in re.findall(r'(src|href)="([^"]+)"', page):
            if reference.startswith(("https://", "#")):
                continue
            self.assertIn("?v=", reference, f"{attribute}={reference} has no content hash")
            self.assertTrue((site / reference.split("?")[0]).is_file(), reference)

    def test_a_cname_that_is_not_a_hostname_fails_the_build(self):
        with self.assertRaises(ValueError):
            self.build("../elsewhere.example/steal")


if __name__ == "__main__":
    unittest.main()
