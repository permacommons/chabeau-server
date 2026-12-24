# Confusing code fences

A four-backtick fence containing a three-backtick one:

````markdown
```python
print("still inside the outer block")
```
This line is also inside.
````

A tilde fence containing backticks:

~~~text
```
not a fence
```
~~~

An empty block:

```
```

An unknown language with attributes:

```no-such-language title="file.txt" {1,3-5}
plain text expected
```

A longer closing fence is valid:

```text
closed by five backticks
`````

Not a closing fence, because of the trailing text:

```text
``` still inside
```

Inline backticks: `` a ` b `` and ``` `` ```.

End of confusing fences.
