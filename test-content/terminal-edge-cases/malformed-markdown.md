# Malformed markdown

Half-finished markup is normal while a reply is streaming, so it must never panic the renderer.

**bold that never closes

*italic **with bold* crossing over**

`inline code that never closes

[link without a target](

[link with a newline
in the label](https://example.com)

[undefined reference][nowhere] and ![image without a url]()

[javascript link](javascript:void) and <notaurl:>

<div><b>unclosed html <br/ &nbsp; &#x1F98A; &#xFFFFFFFF; &bogus;

| Uneven | Table |
|--------|
| one |
| one | two | three | four |

| Header without a separator |
| just pipes |

| Escaped \| pipe | `a \| b` |
|---|:-:|
| | |

####### Seven hashes are not a heading

#

-
*
+

---
***
___

End of malformed markdown.
