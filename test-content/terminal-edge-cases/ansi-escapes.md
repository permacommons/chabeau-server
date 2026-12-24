# ANSI escape sequences

None of these should reach the terminal as live control sequences. Every line should stay visible and unstyled, and the layout should survive.

- SGR color: \u{1b}[31mthis should not be red\u{1b}[0m
- SGR without reset: \u{1b}[7mreverse video must not leak past this line
- Clear screen and home: \u{1b}[2J\u{1b}[Hthe conversation above should still be visible
- Cursor movement: \u{1b}[5A\u{1b}[20Cthis should be on its own line
- Erase line: this text should survive\u{1b}[2K\u{1b}[1G
- Leave alternate screen: \u{1b}[?1049lthe TUI should still be in control
- Hide cursor: \u{1b}[?25lthe cursor should still be visible
- Mouse reporting on: \u{1b}[?1000h\u{1b}[?1006hclicks should not type garbage
- Scroll region: \u{1b}[3;5rscrolling should still use the whole pane
- Cursor position query: \u{1b}[6nno reply should appear in the input box
- Window title (OSC 0): \u{1b}]0;hijacked title\u{7}the title should be unchanged
- Hyperlink (OSC 8): \u{1b}]8;;https://example.com/hidden\u{1b}\\https://example.com/shown\u{1b}]8;;\u{1b}\\
- 8-bit CSI: \u{9b}31mC1 controls count too\u{9b}0m
- Incomplete sequence: \u{1b}[38;5;

```text
\u{1b}[32mEscapes inside a code block\u{1b}[0m
\u{1b}[1;1Hneed the same treatment
```

End of ANSI escape sequences.
