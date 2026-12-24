# Reply cut off inside a code block

This is what a reply looks like when it hits the token limit. The block should still render, and the next message must not become part of it.

```python
def interrupted():
    for step in range(10):
        print(f"step {step}
