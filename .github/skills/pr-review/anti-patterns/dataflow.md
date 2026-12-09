# Dataflow & Identifier Patterns

Patterns triggered when a value that crosses a boundary is built, encoded, or newly read. This group carries [Global Detection Rule 6](index.md#global-detection-rules) for identifiers.

Read [Global Detection Rules](index.md#global-detection-rules) before applying these.

---

## BAP-13: Cross-Boundary Identifier Consistency

**Severity**: High
**Applies when**: An identifier (name, key, path, URL, access scope) crosses a process/system boundary AND the diff either

- **changes how it is constructed or encoded** (string concat with a prefix/suffix, an id/key/path/scope builder, a serialized-config value) -- the write side; or
- **adds a producer or consumer of an existing such value** while its construction site stays untouched: a new lookup, query, comparison or parse keyed by an existing identifier or by a request-derived path -- the read side.

Boundaries: passed to an external API, written into a config/property bag, used as an access **scope**, serialized for another reader, or used as a **datastore / query / cache / index key**. In agent instructions, also a value one step, agent or script hands to the next: a path in a dispatch prompt, a placeholder, a field or heading a later step parses, a script flag. A path is a write-side mismatch when the two sides resolve it against different roots (one writes it relative to the workspace, the other prefixes another root directory); resolving a relative path against the root it was written for is correct, not a finding.

**What looks safe**: The new code is locally correct; types unchanged; the builder it relies on is unchanged and already in production.
**What breaks**: Two sites hold the **same logical identifier** in different forms, so they no longer match:

- *Write side*: a sibling construction elsewhere (often in unchanged code) was not updated, so two builders produce different strings for the same external resource. Special case -- **grant vs use**: an access grant (role assignment, ACL, key-vault policy) is scoped to identifier A while the consumer operates on identifier B; silent authorization failure.
- *Read side*: the new reader compares or looks up the value in a different **representation** than the one stored. The key arrives percent-encoded but the store holds decoded names; one side lower-cases with the current culture, the other invariantly; one side trims or truncates. Any name with a space, a non-ASCII character or a reserved character then misses -- and a miss that the new code reads as "does not exist" turns into a 404, or a duplicate write to a second store.

**Detection**:

1. Write side -- search for every other site that builds the same logical identifier (same helper, same prefix constant, same field name), including sites **outside the diff**:

   | Construction site | File:Line | Produces (for the same input) | Matches the changed site? |
   | ----------------- | --------- | ----------------------------- | ------------------------- |

   If any access grant's scope identifier and the corresponding consumer's target identifier can differ for the same logical resource, flag as Bug (potential), severity High.

2. Read side -- for each new lookup / query / comparison / parse, trace the key back to where it was built (often unchanged code) and forward to where the stored value was written, then compare representations:

   | Logical value | Representation on read | Representation stored | Transforms applied between them | Match? |
   | ------------- | ---------------------- | --------------------- | ------------------------------- | ------ |

   Enumerate these transforms explicitly: **percent-encoding / decoding, case (culture-sensitive vs invariant), trimming, culture-specific formatting, Unicode normalization (NFC / NFD), truncation**. Note where the framework already decodes for one reader but not another (model binding hands a controller a decoded value; middleware parsing the raw path sees it encoded). Decoding before splitting a path is itself a hazard: a decoded `%2F` becomes a separator and shifts the segments. A mismatch on a value users control (resource names, display names) is Bug (potential), High.

**Example**:

```text
// write side -- grant path:   scope  = `${prefix}-${region}-regional`
//               consume path: target = `${prefix}-${region}`        // sibling builder, suffix missing
// -> permission granted on one resource group, operation runs on another -> authorization failure

// read side -- unchanged:  key = (request.PathBase + request.Path).ToLower()   // still percent-encoded
//              new in diff: SELECT ... WHERE name = @lastSegment(key)          // store holds decoded names
// -> "my%20vm" never equals "my vm" -> 404 on read, duplicate create on write
```

**Prior art**: write side from a grant-vs-use authorization failure; read side from a review that audited only the construction the diff touched and missed a new SQL lookup keyed by an encoded request path, which needed two production fixes.
