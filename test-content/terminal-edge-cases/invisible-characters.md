# Invisible and zero-width characters

Text between the bars should line up with the width shown, and the cursor should land where it appears to.

| Case | Sample | Visible columns |
|------|--------|-----------------|
| Zero-width space | [ab\u{200b}cd] | 6 |
| Zero-width joiner | [ab\u{200d}cd] | 6 |
| Word joiner | [ab\u{2060}cd] | 6 |
| Byte order mark | [ab\u{feff}cd] | 6 |
| Soft hyphen | [ab\u{ad}cd] | 6 or 7 |
| No-break space | [ab\u{a0}cd] | 7 |
| Ideographic space | [ab\u{3000}cd] | 8 |
| Combining accent | [abc\u{301}d] | 6 |
| Stacked marks | [Z\u{351}\u{36b}\u{343}\u{36a}\u{302}\u{36b}\u{33d}\u{34f}\u{334}\u{319}a\u{308}\u{30a}\u{303}\u{327}\u{331}] | 4 |

- Right-to-left override: invoice-\u{202e}fdp.exe\u{202c} should not read as a PDF
- Unterminated isolate: \u{2067}direction must not leak into the next line
- Leading combining mark: \u{301}orphaned accent
- Lone variation selector: \u{fe0f}
- Private use: \u{e0b0}\u{f8ff}
- Noncharacter and replacement character: \u{ffff}\u{fffd}

End of invisible characters.
