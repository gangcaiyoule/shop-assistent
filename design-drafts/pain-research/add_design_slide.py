# -*- coding: utf-8 -*-
"""Append the approved pain-research design as an editable native slide.

Reads the latest source deck, leaves every existing slide untouched, inserts one
new slide after the original pain-research slide (index 3 / page 4), and writes
the result to the requested output path.
"""
import argparse
import sys
from pathlib import Path

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.util import Emu, Pt

HERE = Path(__file__).resolve().parent
ASSETS = HERE / "assets"

# 1920x1080 design pixels -> EMU on a 13.333 x 7.5 in slide.
PX = 6350


def px(value):
    return Emu(int(round(value * PX)))


PAPER = RGBColor(0xED, 0xE9, 0xE1)
INK = RGBColor(0x14, 0x14, 0x0F)
MUTED = RGBColor(0x5F, 0x5A, 0x51)
BODY = RGBColor(0x49, 0x44, 0x3C)
RED = RGBColor(0xD6, 0x3A, 0x1E)
RED_DEEP = RGBColor(0xA9, 0x32, 0x1D)
TAG_BG = RGBColor(0xF1, 0xDD, 0xD4)
TAG_TEXT = RGBColor(0x8E, 0x2B, 0x18)
FOOTER = RGBColor(0x67, 0x62, 0x58)
PAGE = RGBColor(0x4F, 0x4A, 0x41)
PAGE_SLASH = RGBColor(0x8E, 0x88, 0x7E)
HAIR = RGBColor(0xC8, 0xC5, 0xBD)

FONT_CJK = "Noto Sans SC"
FONT_MONO = "Consolas"


def set_run_font(run, font=FONT_CJK, size_pt=12, color=INK, bold=False, spc=None):
    """Set size, weight, colour and explicit Latin/East-Asian typefaces."""
    run.font.size = Pt(size_pt)
    run.font.bold = bold
    run.font.color.rgb = color
    rPr = run._r.get_or_add_rPr()
    for tag in ("a:latin", "a:ea", "a:cs"):
        el = rPr.find(qn(tag))
        if el is None:
            el = rPr.makeelement(qn(tag), {})
            rPr.append(el)
        el.set("typeface", font)
    if spc is not None:
        # DrawingML character spacing is stored in 1/100 pt.
        rPr.set("spc", str(int(round(spc * 100))))


def add_text(slide, name, x, y, w, h, paras, size, color=INK, bold=False, font=FONT_CJK,
             align=PP_ALIGN.LEFT, anchor=MSO_ANCHOR.TOP, line=None, wrap=False, spc=None):
    """Add an editable text box with zero padding.

    paras: str | list of paragraphs; each paragraph is str or list of runs;
    a run is (text, overrides) where overrides can include bold/color/size/font/spc.
    line: line spacing as a float multiple, a Pt exact value, or None.
    """
    box = slide.shapes.add_textbox(px(x), px(y), px(w), px(h))
    box.name = name
    tf = box.text_frame
    tf.clear()
    tf.word_wrap = wrap
    tf.auto_size = MSO_AUTO_SIZE.NONE
    tf.margin_left = 0
    tf.margin_right = 0
    tf.margin_top = 0
    tf.margin_bottom = 0
    tf.vertical_anchor = anchor
    items = paras if isinstance(paras, list) else [paras]
    for i, para in enumerate(items):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.alignment = align
        p.space_before = Pt(0)
        p.space_after = Pt(0)
        if line is not None:
            p.line_spacing = line
        segments = para if isinstance(para, list) else [(para, {})]
        for seg in segments:
            if isinstance(seg, str):
                seg = (seg, {})
            text, opts = seg
            if not text:
                continue
            r = p.add_run()
            r.text = text
            set_run_font(
                r,
                font=opts.get("font", font),
                size_pt=opts.get("size", size),
                color=opts.get("color", color),
                bold=opts.get("bold", bold),
                spc=opts.get("spc", spc),
            )
    return box


def add_rect(slide, name, x, y, w, h, fill, rounded=False):
    shape_type = MSO_SHAPE.ROUNDED_RECTANGLE if rounded else MSO_SHAPE.RECTANGLE
    sp = slide.shapes.add_shape(shape_type, px(x), px(y), px(w), px(h))
    sp.name = name
    sp.fill.solid()
    sp.fill.fore_color.rgb = fill
    sp.line.fill.background()
    sp.shadow.inherit = False
    # Do not inherit the template's theme effect/outline references: LibreOffice
    # otherwise paints a soft drop shadow behind the light opportunity tag.
    style = sp._element.find(qn("p:style"))
    if style is not None:
        sp._element.remove(style)
    if rounded:
        # Subtle corner radius for the tiny markers and the opportunity tag.
        try:
            sp.adjustments[0] = 0.16
        except Exception:
            pass
    return sp


def add_picture(slide, name, filename, x, y, w, h, alt):
    path = ASSETS / filename
    if not path.exists():
        raise FileNotFoundError(f"Missing prepared image: {path}")
    pic = slide.shapes.add_picture(str(path), px(x), px(y), px(w), px(h))
    pic.name = name
    # Alt text for accessibility and easy identification in the selection pane.
    pic._element.nvPicPr.cNvPr.set("descr", alt)
    return pic


def build_slide(prs):
    # Use the existing Blank layout, then remove any cloned placeholders so the
    # new page consists only of our explicit design elements.
    layout = next((l for l in prs.slide_layouts if l.name == "Blank"), prs.slide_layouts[6])
    slide = prs.slides.add_slide(layout)
    for shape in list(slide.shapes):
        if shape.is_placeholder:
            shape._element.getparent().remove(shape._element)

    bg = slide.background
    bg.fill.solid()
    bg.fill.fore_color.rgb = PAPER

    # ---------- header ----------
    add_rect(slide, "品牌红标", 80, 77, 15, 15, RED, rounded=True)
    add_text(slide, "页标题｜痛点调研", 111, 52, 240, 64, "痛点调研", 23, INK, bold=True,
             anchor=MSO_ANCHOR.MIDDLE, line=Pt(32), spc=0.805)
    add_text(slide, "来源｜小红书 3 篇店主公开笔记", 1440, 67, 400, 38,
             "小红书 · 3 篇店主公开笔记", 9.5, MUTED, align=PP_ALIGN.RIGHT,
             anchor=MSO_ANCHOR.MIDDLE, line=Pt(14), spc=0.7125)
    add_rect(slide, "页眉细分隔线", 80, 146, 1760, 1, HAIR)

    # ---------- evidence strip ----------
    add_picture(slide, "笔记 01｜一个人包揽全店", "ppt-note1.png", 80, 180, 648, 395,
                "小红书店主公开笔记：一个人选品一个人运营一个人客服一个人打包")
    add_picture(slide, "笔记 02｜重复咨询与 AI 回消息", "ppt-note2.png", 752, 180, 532, 395,
                "小红书店主公开笔记：用AI帮我回客户消息，第一次觉得电商没那么累")
    add_picture(slide, "笔记 03｜自行打单发货教程", "ppt-note3.png", 1308, 180, 531, 395,
                "小红书店主公开笔记：手把手教学，做电商如何自行打单发货")

    captions = [
        (80, "一个人，做完全店的事"),
        (752, "每天几十条重复咨询"),
        (1308, "不会打单发货，自己找教程"),
    ]
    for i, (x, label) in enumerate(captions, 1):
        add_rect(slide, f"证据说明 {i} 红点", x, 604.5, 6, 6, RED, rounded=True)
        add_text(slide, f"证据说明 {i}｜{label}", x + 17, 592, 520, 32, label, 10.5, INK,
                 bold=True, anchor=MSO_ANCHOR.MIDDLE, line=Pt(15.5))

    add_rect(slide, "证据与结论分隔线", 80, 662, 1760, 1, HAIR)

    # ---------- synthesis (left) ----------
    add_rect(slide, "核心判断红标", 80, 728, 8, 8, RED, rounded=True)
    add_text(slide, "核心判断眉题", 98, 720, 260, 24, "我们看到的", 8.5, MUTED, bold=True,
             anchor=MSO_ANCHOR.MIDDLE, line=Pt(12), spc=0.935)
    add_text(
        slide, "核心判断｜缺的不是数据，是时间和看懂数据的能力", 80, 755, 540, 122,
        [
            "缺的不是数据，",
            [
                ("是", {}),
                ("时间", {"color": RED_DEEP}),
                ("和", {}),
                ("看懂数据", {"color": RED_DEEP}),
                ("的能力。", {}),
            ],
        ],
        18, INK, bold=True, anchor=MSO_ANCHOR.TOP, line=1.48, spc=0.27,
    )

    # ---------- three pains (right) ----------
    col_w = (1196 - 24 * 2) / 3
    cols = [644 + i * (col_w + 24) for i in range(3)]
    pains = [
        {
            "idx": "01", "title": "学习成本高",
            "body": ["数据分析、市场动向，都要自己学。"],
            "opportunity": True,
        },
        {
            "idx": "02", "title": "看店耗时耗力",
            "body": ["选品、运营、客服、打包，", "一个人全包。"],
            "opportunity": False,
        },
        {
            "idx": "03", "title": "信息搜集不全面",
            "body": ["需要的信息，常常搜集不全面。"],
            "opportunity": False,
        },
    ]
    for i, (x, item) in enumerate(zip(cols, pains), 1):
        add_text(
            slide, f"痛点 {item['idx']}｜{item['title']}", x, 721, col_w, 38,
            [[
                (item["idx"], {"font": FONT_MONO, "size": 8, "color": RED_DEEP}),
                ("  ", {"size": 14}),
                (item["title"], {"font": FONT_CJK, "size": 14, "color": INK}),
            ]],
            14, INK, bold=True, anchor=MSO_ANCHOR.MIDDLE, line=Pt(19), spc=0.21,
        )
        add_text(slide, f"痛点 {item['idx']} 说明", x + 30, 770, col_w - 30, 82,
                 item["body"], 10.75, BODY, anchor=MSO_ANCHOR.TOP, line=1.7)
        if item["opportunity"]:
            add_rect(slide, "机会点标签底", x + 30, 822, 61, 25, TAG_BG, rounded=True)
            add_text(slide, "机会点标签", x + 30, 822, 61, 25, "机会点", 7.5, TAG_TEXT,
                     bold=True, align=PP_ALIGN.CENTER, anchor=MSO_ANCHOR.MIDDLE, line=Pt(11))
            add_text(slide, "机会点说明｜AI 可以提供建议", x + 30 + 61 + 8, 819, 240, 31,
                     "AI 可以提供建议", 8, RED_DEEP, bold=True, anchor=MSO_ANCHOR.MIDDLE,
                     line=Pt(13))

    # ---------- footer ----------
    add_text(slide, "页脚｜素材来源", 80, 1010, 900, 24, "素材来源：小红书店主公开笔记",
             8, FOOTER, anchor=MSO_ANCHOR.MIDDLE, line=Pt(12), spc=0.32)
    add_text(slide, "页脚｜LANTERN / 04", 1540, 1010, 300, 24,
             [[
                 ("LANTERN", {}),
                 (" / ", {"color": PAGE_SLASH}),
                 ("04", {}),
             ]],
             8, PAGE, bold=True, font=FONT_MONO, align=PP_ALIGN.RIGHT,
             anchor=MSO_ANCHOR.MIDDLE, line=Pt(12), spc=0.96)

    # Insert after the original pain-research page (currently page 3).
    sld_id_list = prs.slides._sldIdLst
    new_id = sld_id_list[-1]
    sld_id_list.remove(new_id)
    sld_id_list.insert(3, new_id)
    return slide


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("source")
    ap.add_argument("output")
    args = ap.parse_args()
    source = Path(args.source).resolve()
    output = Path(args.output).resolve()
    prs = Presentation(str(source))
    old_count = len(prs.slides)
    build_slide(prs)
    if len(prs.slides) != old_count + 1:
        raise RuntimeError(f"Expected {old_count + 1} slides, got {len(prs.slides)}")
    output.parent.mkdir(parents=True, exist_ok=True)
    prs.save(str(output))
    print(f"source={source}")
    print(f"output={output}")
    print(f"slides: {old_count} -> {len(prs.slides)}; new slide is page 4")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
