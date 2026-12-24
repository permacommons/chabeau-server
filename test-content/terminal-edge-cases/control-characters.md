# Control characters

- Carriage return: this prefix should not be overwritten\u{d}OVERWRITTEN
- Backspace: abc\u{8}\u{8}\u{8}xyz
- Bell: \u{7}\u{7}\u{7}no beeping
- NUL: before\u{0}after
- Delete: before\u{7f}after
- Vertical tab: before\u{b}after
- Form feed: before\u{c}after
- Shift out: \u{e}this should not turn into line-drawing glyphs\u{f}
- Next line (C1): before\u{85}after
- Line separator: before\u{2028}after
- Paragraph separator: before\u{2029}after

Windows line endings:\u{d}
first CRLF line\u{d}
second CRLF line\u{d}

```text
progress  10%\u{d}progress  50%\u{d}progress 100%
CRLF inside a code block\u{d}
last line\u{d}
```

End of control characters.
