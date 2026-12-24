# Long lines without break opportunities

A 400-character word:

abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0abcdefghi0

A long bare URL, which should stay clickable or copyable when wrapped:

https://example.com/segment-001/segment-002/segment-003/segment-004/segment-005/segment-006/segment-007/segment-008/segment-009/segment-010/segment-011/segment-012/segment-013/segment-014/segment-015/segment-016/segment-017/segment-018/segment-019/segment-020/segment-021/segment-022/segment-023/segment-024/segment-025/segment-026/segment-027/segment-028/segment-029/segment-030?token=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef

A long markdown link: [short label](https://example.com/segment-001/segment-002/segment-003/segment-004/segment-005/segment-006/segment-007/segment-008/segment-009/segment-010/segment-011/segment-012/segment-013/segment-014/segment-015/segment-016/segment-017/segment-018/segment-019/segment-020/segment-021/segment-022/segment-023/segment-024/segment-025/segment-026/segment-027/segment-028/segment-029/segment-030?token=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef)

Long inline code: `x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_x_`

CJK text without spaces, where wide characters may straddle the right edge:

A漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文漢字仮名交じり文

Emoji without spaces:

🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉🦊🐢🐙🦉

```json
{"note":"code blocks may scroll, wrap or truncate, but must not break the layout","data":"01234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789"}
```

End of long lines.
