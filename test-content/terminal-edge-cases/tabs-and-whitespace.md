# Tabs and whitespace

```make
build:
	go build ./...
	@if [ -n "$(V)" ]; then \
		echo "nested tab"; \
	fi
```

Tab stops, where the bars should line up:

```text
a	b	|
ab	c	|
abc	d	|
漢	e	|
```

Mixed indentation:

```python
def f():
	if True:
        return "eight spaces above a tab"
```

Runs of      spaces and	tabs in		prose.

A hard break uses two trailing spaces:  
this should be on a new line.

Whitespace-only lines and trailing blanks in code:

```text
first                                                                                                                        
   
	


last
```







Seven blank lines above should not confuse the scroll position.
