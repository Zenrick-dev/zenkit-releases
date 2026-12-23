## Best Practices

1. **Always run watch mode** in development — stale graphs produce stale context
2. **Exclude generated files** — they inflate the graph with noise
3. **Benchmark first** — measure token usage for 1 week without, 1 week with
4. **Combine with output constraints** — graph reduces input, prompt engineering reduces output
5. **Use `.code-review-graphignore`** for build artifacts, `node_modules`, `dist/`
6. **Keep sessions short** — fresh sessions + graph = optimal token efficiency
7. **Multi-repo registration** for microservice architectures
