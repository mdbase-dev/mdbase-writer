---
kind: mdbase.type
name: writer-manuscript
version: 2
description: A manuscript for mdbase writer.
schema:
  dialect: json-schema-2020-12
  value:
    $schema: https://json-schema.org/draft/2020-12/schema
    type: object
    additionalProperties: true
    # `type` is not constrained here: type selection has already decided that
    # this record is a manuscript, and it may carry other types too.
    required: [title]
    properties:
      title: { type: string, minLength: 1 }
      subtitle: { type: string }
      # Quarto's options take Quarto's own shapes: a value or a list of them.
      author:
        oneOf:
          - { type: [string, object] }
          - { type: array, items: { type: [string, object] } }
      affiliations:
        oneOf:
          - { type: [string, object] }
          - { type: array, items: { type: [string, object] } }
      authors:
        type: array
        items:
          oneOf:
            - type: string
              minLength: 1
            - type: object
              additionalProperties: true
              required: [name]
              properties:
                name: { type: string, minLength: 1 }
                affiliation: { type: string }
      abstract: { type: string }
      date: { type: string }
      keywords:
        oneOf:
          - { type: string }
          - { type: array, items: { type: string } }
      lang: { type: string, minLength: 1 }
      csl: { type: string, minLength: 1 }
      bibliography:
        oneOf:
          - { type: string }
          - { type: array, items: { type: string } }
      nocite:
        oneOf:
          - { type: string }
          - { type: array, items: { type: string } }
      template: { type: string, minLength: 1 }
      number-sections: { type: boolean }
      toc: { type: boolean }
      lof: { type: boolean }
      lot: { type: boolean }
# A record is a manuscript because it says so (`type: writer-manuscript`),
# wherever it lives. The explicit type field decides this on its own; the rule
# below keeps it working in collections that turn explicit type keys off.
match:
  where:
    type:
      contains: writer-manuscript
implements:
  - contract: dev.mdbase.writer.manuscript
    version: 1.0.0-beta.3
    fields:
      title: title
      subtitle: subtitle
      author: author
      affiliations: affiliations
      authors: authors
      abstract: abstract
      date: date
      keywords: keywords
      lang: lang
      csl: csl
      bibliography: bibliography
      nocite: nocite
      template: template
      number-sections: number-sections
      toc: toc
      lof: lof
      lot: lot
---

# Writer manuscript

The starter type for mdbase writer manuscripts. The body is the manuscript's
Markdown, and its fields are Quarto's document options; options the type does
not list (`crossref`, `format`, …) are allowed too.
