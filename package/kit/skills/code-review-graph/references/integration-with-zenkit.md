## Integration with ZenKit

### Complementary Skills

| ZenKit Skill | How It Complements |
|-------------------|--------------------|
| `context-compression` | Graph reduces input context; compression reduces output verbosity |
| `coordinator-mode` | Graph-aware workers can be dispatched with precise file lists |
| `verify-changes` | After graph-informed review, verify changes via execution |
| `batch-operations` | Graph's blast radius informs which files need batch updates |

### Recommended Session Architecture

```
1. Start fresh session for each distinct task
2. Graph pre-filters context → AI reads only blast radius
3. Context compression summarizes completed phases
4. Memory system saves key decisions for next session
5. Result: minimum tokens, maximum quality
```

---

