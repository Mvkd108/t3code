/**
 * Product store errors.
 */

import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

function summarizeSchemaIssue(issue: SchemaIssue.Issue): string {
  switch (issue._tag) {
    case "Filter":
    case "Encoding":
    case "Pointer":
      return `${issue._tag}(${summarizeSchemaIssue(issue.issue)})`;
    case "Composite":
    case "AnyOf":
      return `${issue._tag}(${issue.issues.map(summarizeSchemaIssue).join(",")})`;
    default:
      return issue._tag;
  }
}

export class ProductStoreError extends Schema.TaggedErrorClass<ProductStoreError>()(
  "ProductStoreError",
  {
    operation: Schema.String,
    detail: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail === undefined
      ? `Product store error in ${this.operation}`
      : `Product store error in ${this.operation}: ${this.detail}`;
  }
}

export class ProductStoreDecodeError extends Schema.TaggedErrorClass<ProductStoreDecodeError>()(
  "ProductStoreDecodeError",
  {
    operation: Schema.String,
    issue: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  static fromSchemaError(operation: string, cause: Schema.SchemaError): ProductStoreDecodeError {
    return new ProductStoreDecodeError({
      operation,
      issue: summarizeSchemaIssue(cause.issue),
      cause,
    });
  }

  override get message(): string {
    return `Product store decode error in ${this.operation}: ${this.issue}`;
  }
}

export type ProductStoreFailure = ProductStoreError | ProductStoreDecodeError;
