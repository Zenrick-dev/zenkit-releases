## Configuration

### Ignore File

Create `.code-review-graphignore` at project root (uses `.gitignore` syntax):

```
# Build artifacts
dist/**
.next/**
build/**

# Dependencies
node_modules/**
vendor/**

# Generated files
generated/**
*.generated.ts
*.min.js

# Test fixtures (if large)
__fixtures__/**
```

> Excluding generated files and build artifacts is critical — they inflate the graph with meaningless nodes.

### Multi-Repo Setup

For microservice architectures:

```bash
# Register additional repos
code-review-graph register /path/to/other/repo

# List all registered repos
code-review-graph repos
```

The MCP server serves context across all registered repositories.

---

