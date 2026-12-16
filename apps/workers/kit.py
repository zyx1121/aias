"""The store's look for Gradio apps: the same colours, type, corners and fonts as the store, light only.

The values mirror web/src/base.css and web/src/zyx-theme.css (ui.zyx.tw). Fonts
are served by the app itself under /aias-kit, because app containers have no
network and the page must not depend on another origin.
"""
from pathlib import Path

import gradio as gr

FONTS = Path(__file__).with_name("kit-fonts")
PREFIX = "/aias-kit"

# Store tokens, light mode.
BACKGROUND = "#ffffff"
FOREGROUND = "#0a0a0a"
PRIMARY = "#171717"
PRIMARY_FOREGROUND = "#fafafa"
MUTED = "#f5f5f5"
MUTED_FOREGROUND = "#737373"
BORDER = "#e5e5e5"
RING = "#a1a1a1"
RADIUS = "16px"        # --radius: buttons, inputs
CARD_RADIUS = "22px"   # rounded-xl: cards
FONT = ["Inter", "Noto Sans TC Variable", "system-ui", "sans-serif"]
FONT_MONO = ["Geist Mono Variable", "ui-monospace", "monospace"]

_VALUES = {
    "body_background_fill": BACKGROUND,
    "body_text_color": FOREGROUND,
    "body_text_color_subdued": MUTED_FOREGROUND,
    "body_text_size": "1rem",
    "prose_text_size": "1rem",
    "block_label_text_size": "1rem",
    "block_title_text_size": "1rem",
    "background_fill_primary": BACKGROUND,
    "background_fill_secondary": MUTED,
    "border_color_primary": BORDER,
    "border_color_accent": RING,
    "color_accent": PRIMARY,
    "color_accent_soft": MUTED,
    "link_text_color": FOREGROUND,
    "link_text_color_hover": FOREGROUND,
    "link_text_color_visited": FOREGROUND,
    "block_background_fill": BACKGROUND,
    "block_border_color": BORDER,
    "block_border_width": "1px",
    "block_radius": CARD_RADIUS,
    "block_shadow": "none",
    "block_padding": "16px",
    "block_label_background_fill": BACKGROUND,
    "block_label_text_color": MUTED_FOREGROUND,
    "block_label_border_color": BORDER,
    "block_label_radius": RADIUS,
    "block_title_text_color": FOREGROUND,
    "block_title_text_weight": "500",
    "block_info_text_color": MUTED_FOREGROUND,
    "panel_background_fill": BACKGROUND,
    "panel_border_color": BORDER,
    "container_radius": CARD_RADIUS,
    "layout_gap": "16px",
    "form_gap_width": "0px",
    "input_background_fill": BACKGROUND,
    "input_background_fill_focus": BACKGROUND,
    "input_background_fill_hover": BACKGROUND,
    "input_border_color": BORDER,
    "input_border_color_focus": RING,
    "input_border_color_hover": BORDER,
    "input_border_width": "1px",
    "input_radius": RADIUS,
    "input_shadow": "none",
    "input_shadow_focus": f"0 0 0 3px {BORDER}",
    "input_placeholder_color": MUTED_FOREGROUND,
    "input_text_size": "1rem",
    "button_border_width": "1px",
    "button_transform_hover": "none",
    "button_transform_active": "none",
    "button_large_radius": "9999px",
    "button_medium_radius": "9999px",
    "button_small_radius": "9999px",
    "button_large_text_size": "1rem",
    "button_medium_text_size": "1rem",
    "button_small_text_size": "0.875rem",
    "button_large_text_weight": "500",
    "button_medium_text_weight": "500",
    "button_small_text_weight": "500",
    "button_primary_background_fill": PRIMARY,
    "button_primary_background_fill_hover": "#262626",
    "button_primary_border_color": PRIMARY,
    "button_primary_border_color_hover": "#262626",
    "button_primary_text_color": PRIMARY_FOREGROUND,
    "button_primary_text_color_hover": PRIMARY_FOREGROUND,
    "button_primary_shadow": "none",
    "button_primary_shadow_hover": "none",
    "button_secondary_background_fill": BACKGROUND,
    "button_secondary_background_fill_hover": MUTED,
    "button_secondary_border_color": BORDER,
    "button_secondary_border_color_hover": BORDER,
    "button_secondary_text_color": FOREGROUND,
    "button_secondary_text_color_hover": FOREGROUND,
    "button_secondary_shadow": "none",
    "button_secondary_shadow_hover": "none",
    "button_cancel_background_fill": BACKGROUND,
    "button_cancel_background_fill_hover": MUTED,
    "button_cancel_border_color": BORDER,
    "button_cancel_text_color": FOREGROUND,
    "checkbox_background_color_selected": PRIMARY,
    "checkbox_border_color_selected": PRIMARY,
    "checkbox_label_background_fill": BACKGROUND,
    "checkbox_label_background_fill_selected": MUTED,
    "checkbox_label_border_color": BORDER,
    "checkbox_label_border_color_selected": RING,
    "slider_color": PRIMARY,
    "loader_color": PRIMARY,
    "code_background_fill": MUTED,
    "table_border_color": BORDER,
    "table_even_background_fill": BACKGROUND,
    "table_odd_background_fill": MUTED,
    "table_radius": RADIUS,
    "error_background_fill": BACKGROUND,
    "error_border_color": BORDER,
    "error_text_color": FOREGROUND,
    "error_icon_color": FOREGROUND,
    "shadow_drop": "none",
    "shadow_drop_lg": "none",
}

CSS = """
.gradio-container h1, .gradio-container h2 { font-size: 1.5rem !important; line-height: 2rem !important; font-weight: 500 !important; }
.gradio-container h3 { font-size: 1rem !important; line-height: 1.5rem !important; font-weight: 500 !important; }
.gradio-container button { min-height: 2.5rem; }
footer { display: none !important; }
"""


def _head() -> str:
    faces = [
        f'@font-face {{ font-family: "Inter"; src: url("{PREFIX}/InterVariable.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }}',
    ]
    noto = FONTS / "noto-sans-tc.css"
    css = noto.read_text(encoding="utf-8").replace("./files/", f"{PREFIX}/files/") if noto.exists() else ""
    # Light only: Gradio follows the system colour scheme unless told otherwise.
    script = "<script>if(!new URLSearchParams(location.search).has('__theme')){const u=new URL(location);u.searchParams.set('__theme','light');history.replaceState(null,'',u)}document.documentElement.style.colorScheme='light'</script>"
    return f"<style>{' '.join(faces)}{css}</style>{script}"


def theme() -> gr.themes.Base:
    base = gr.themes.Base(font=FONT, font_mono=FONT_MONO, primary_hue=gr.themes.colors.neutral, secondary_hue=gr.themes.colors.neutral, neutral_hue=gr.themes.colors.neutral)
    base = base.set(**_VALUES)
    # Every dark value repeats its light one, so a dark system setting changes nothing.
    names = [name for name in vars(base) if not name.startswith("_") and not name.endswith("_dark") and hasattr(base, f"{name}_dark")]
    return base.set(**{f"{name}_dark": getattr(base, name) for name in names})


def options() -> dict:
    """mount_gradio_app options that give an app the store's look."""
    return {"theme": theme(), "css": CSS, "head": _head(), "footer_links": []}


def mount_fonts(app) -> None:
    from fastapi.staticfiles import StaticFiles
    if FONTS.exists():
        app.mount(PREFIX, StaticFiles(directory=FONTS), name="aias-kit")
