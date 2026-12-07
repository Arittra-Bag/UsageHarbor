# Weekly digest file creation

## Status

Accepted.

## Context

Scheduled digests save once per week to the selected folder. The previous save used a temporary file, a hard link and a writer id.

## Decision

Create the Markdown file exclusively and try numbered names when its name is taken. Record the delivery in `weekly-digest.json` with the folder, week and file name after the digest is written. Ignore the legacy `writer` key when reading existing records.

## Consequences

An interrupted write can leave an empty or incomplete file. A retry uses the next free name. A failure recording a completed digest can also produce a numbered copy on retry.
