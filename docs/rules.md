# Code Organization Rules for Convex Application

## The Fundamental Rule

**Every piece of code has exactly ONE correct location based on its purpose.** If you're unsure where something belongs, these rules will tell you definitively.

## CRITICAL RULE: Types and Schemas

### **ALL schemas MUST go in `lib/schemas`**
### **ALL types MUST be derived from schemas in `lib/types`**
### **NEVER create inline schemas or types in domain folders**

```typescript
// ❌ WRONG: convex/entities/entity.schema.ts
// ❌ WRONG: convex/entities/entity.types.ts
// ❌ WRONG: components/container/types.ts

// ✅ CORRECT: lib/schemas/entity.ts
export const EntitySchema = z.object({...});

// ✅ CORRECT: lib/types/entity.ts
import { EntitySchema } from '@/lib/schemas/entity';
export type Entity = z.infer<typeof EntitySchema>;
```

**This is non-negotiable. Types are ONLY inferred from Zod schemas. Manual type definitions are forbidden.**

---

## Context Pattern Rules

### Authentication & Organization Context

**All Convex functions receive context via Convex auth:**

1. **CreateContext** - For create operations:
   - `userId: string` - Maps to `created_by` in database
   - `orgId: string` - Organization identifier

2. **UpdateContext** - For update operations:
   - `userId: string` - Maps to `updated_by` in database  
   - `orgId: string` - Organization identifier
   - `requestingOrgId?: string` - For org access verification

3. **DeleteContext** - For delete operations:
   - `userId: string` - For audit trail
   - `orgId: string` - Organization identifier
   - `requestingOrgId?: string` - For org access verification

**IMPORTANT RULES:**
- **Schemas NEVER include context fields** - Context is always extracted from Convex auth
- **Context is extracted in handlers** - Use `ctx.auth.getUserIdentity()` to get context
- **Types are ONLY derived from schemas** - Never define types manually in domains

```typescript
// ✅ CORRECT: Schema without context
export const CreateEntityInputSchema = z.object({
  type: EntityTypeSchema,
  metadata: z.object({}).optional(),
});

// ✅ CORRECT: Convex function with context extraction
export const createEntity = mutation({
  args: {
    type: v.string(),
    metadata: v.optional(v.object({})),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Unauthorized");
    
    const userId = identity.subject;
    const orgId = identity.orgId || 'default';
    // userId maps to created_by
  },
});

// ❌ WRONG: Schema with context fields
export const CreateEntityInputSchema = z.object({
  type: EntityTypeSchema,
  metadata: z.object({}).optional(),
  createdBy: z.string(), // NEVER put context in schemas!
  orgId: z.string(),     // NEVER put context in schemas!
});
```

## Convex Function Parameter Rules

**Convex functions use their own argument validation system:**

### Key Principles:

1. **Use Convex validators** - Use `v` validators for Convex function arguments
2. **Validate with Zod in handler** - Parse args with Zod schemas inside the handler
3. **Context from auth** - Extract user context from `ctx.auth.getUserIdentity()`
4. **Consistent error handling** - Always check auth and throw consistent errors

### Examples:

```typescript
// ✅ CORRECT - Convex mutation with proper validation
import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { CreateContainerSchema } from '@/lib/schemas/container';

export const createContainer = mutation({
  args: {
    name: v.string(),
    type: v.string(),
    description: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // Extract auth context
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Unauthorized");
    
    // Validate with Zod
    const validated = CreateContainerSchema.parse(args);
    
    // Use context for database fields
    await ctx.db.insert("containers", {
      ...validated,
      created_by: identity.subject,
      org_id: identity.orgId || 'default',
    });
  },
});

// ✅ CORRECT - Query with ID parameter
export const getContainer = query({
  args: { id: v.id("containers") },
  handler: async (ctx, args) => {
    const container = await ctx.db.get(args.id);
    if (!container) throw new Error("Container not found");
    return container;
  },
});

// ✅ CORRECT - Action for external API calls
export const processDocument = action({
  args: {
    documentId: v.id("documents"),
    options: v.optional(v.object({
      format: v.string(),
      quality: v.number(),
    })),
  },
  handler: async (ctx, args) => {
    // Actions can call external APIs
    const response = await fetch("https://api.example.com/process", {
      method: "POST",
      body: JSON.stringify(args),
    });
    return response.json();
  },
});
```

---

## 1. What Goes in `lib/schemas`

**ONLY Zod schemas that define data structures used across the application.**

✅ **PUT HERE:**
- Zod schemas for all data models
- Zod schemas for input validation
- Zod schemas for API responses
- Enums used in schemas

❌ **DO NOT PUT HERE:**
- TypeScript types (these go in lib/types)
- UI-only validation schemas
- Convex validators (use `v` in Convex functions)

```typescript
// ✅ CORRECT: lib/schemas/container.ts
export const CreateContainerSchema = z.object({
  name: z.string().min(1).max(255),
  type: z.enum(['investigation', 'cost_assessment']),
});

// ❌ WRONG: Types should not be exported from schema files
// export type CreateContainerInput = z.infer<typeof CreateContainerSchema>;
```

---

## 2. What Goes in `lib/types`

**ALL TypeScript types used across the application, derived from Zod schemas.**

✅ **PUT HERE:**
- Types derived from Zod schemas using z.infer
- Utility types (Result<T>, Maybe<T>)
- Cross-cutting concerns (PaginatedResult<T>)
- Context types

❌ **DO NOT PUT HERE:**
- Zod schemas (these go in lib/schemas)
- Component-specific props that aren't shared
- Convex-generated types (use from convex/_generated)

```typescript
// ✅ CORRECT: lib/types/container.ts
import { CreateContainerSchema, ContainerSchema } from '@/lib/schemas/container';
import { z } from 'zod';

export type CreateContainerInput = z.infer<typeof CreateContainerSchema>;
export type Container = z.infer<typeof ContainerSchema>;

// ✅ CORRECT: lib/types/api.ts
export type ActionResult<T> =
  | { success: true; data: T }
  | { success: false; error: string };
```

---

## 3. What Goes in `lib/constants`

**ONLY constants used across the application.**

✅ **PUT HERE:**
- Shared enums
- Configuration constants
- Error codes
- Status values

❌ **DO NOT PUT HERE:**
- UI text/labels (unless shared)
- Domain-specific rules
- Environment variables

```typescript
// ✅ CORRECT: lib/constants/status.ts
export const CONTAINER_STATUS = {
  DRAFT: 'draft',
  ACTIVE: 'active',
  ARCHIVED: 'archived'
} as const;
```

---

## 4. What Goes in `convex/[domain]`

**Convex backend functions organized by domain.**

### File Structure:
- `queries.ts` - Read operations
- `mutations.ts` - Write operations  
- `actions.ts` - External API calls

✅ **PUT HERE:**
- Query functions for reading data
- Mutation functions for writing data
- Action functions for external APIs
- Business logic within handlers

❌ **DO NOT PUT HERE:**
- Zod schema definitions (use lib/schemas)
- Type definitions (use lib/types)
- UI components
- React hooks

```typescript
// ✅ CORRECT: convex/containers/mutations.ts
import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { CreateContainerSchema } from '@/lib/schemas/container';

export const createContainer = mutation({
  args: {
    name: v.string(),
    type: v.string(),
  },
  handler: async (ctx, args) => {
    // Business logic here
    const validated = CreateContainerSchema.parse(args);
    
    // Auth check
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Unauthorized");
    
    // Database operation
    return await ctx.db.insert("containers", {
      ...validated,
      created_by: identity.subject,
    });
  },
});
```

---

## 5. What Goes in `convex/schema.ts`

**Convex database schema definition ONLY.**

✅ **PUT HERE:**
- Convex table definitions using defineTable
- Database indexes
- Convex validators for database fields

❌ **DO NOT PUT HERE:**
- Business logic
- Zod schemas
- TypeScript type definitions

```typescript
// ✅ CORRECT: convex/schema.ts
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  containers: defineTable({
    name: v.string(),
    type: v.string(),
    status: v.string(),
    created_by: v.string(),
    org_id: v.string(),
    created_at: v.number(),
  }).index("by_org", ["org_id"]),
});
```

---

## 6. What Goes in `lib/hooks`

**Reusable React hooks that wrap Convex hooks and add business logic.**

✅ **PUT HERE:**
- Custom hooks wrapping useQuery
- Custom hooks wrapping useMutation
- Utility hooks (useDebounce, etc.)
- Hooks with error handling

❌ **DO NOT PUT HERE:**
- Component-specific logic
- UI state (use Zustand stores)
- Non-hook functions

```typescript
// ✅ CORRECT: lib/hooks/use-container.ts
import { useQuery, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";

export const useContainer = (containerId: string | null) => {
  const container = useQuery(
    containerId ? api.containers.queries.getContainer : undefined,
    containerId ? { id: containerId } : undefined
  );
  
  return {
    container,
    isLoading: container === undefined,
    error: container instanceof Error ? container : null,
  };
};
```

---

## 7. What Goes in `lib/stores`

**Zustand stores for UI state management ONLY.**

✅ **PUT HERE:**
- UI state (sidebar open/closed, modals, etc.)
- Client-only preferences
- Temporary form state

❌ **DO NOT PUT HERE:**
- Server state (use Convex)
- Business logic
- Data fetching

```typescript
// ✅ CORRECT: lib/stores/ui.ts
import { create } from 'zustand';

export const useUIStore = create((set) => ({
  sidebarOpen: true,
  toggleSidebar: () => set((state) => ({
    sidebarOpen: !state.sidebarOpen
  })),
}));
```

---

## 8. What Goes in `lib/utils`

**Utility functions and business logic helpers.**

✅ **PUT HERE:**
- Pure utility functions
- Business rule validators
- Data transformers
- Helper functions

❌ **DO NOT PUT HERE:**
- React components
- Hooks
- API calls

```typescript
// ✅ CORRECT: lib/utils/container-rules.ts
export const validateContainerTransition = (
  currentStatus: string,
  newStatus: string
): boolean => {
  const transitions: Record<string, string[]> = {
    draft: ['active', 'archived'],
    active: ['completed', 'archived'],
    completed: ['archived'],
    archived: [],
  };
  
  return transitions[currentStatus]?.includes(newStatus) || false;
};
```

---

## 9. What Goes in `lib/errors`

**Custom error classes for consistent error handling.**

✅ **PUT HERE:**
- Domain-specific error classes
- Error factories
- Error type guards

❌ **DO NOT PUT HERE:**
- Business logic
- UI components
- Non-error related code

```typescript
// ✅ CORRECT: lib/errors/container.ts
export class ContainerNotFoundError extends Error {
  constructor(id: string) {
    super(`Container ${id} not found`);
    this.name = 'ContainerNotFoundError';
  }
}
```

---

## 10. What Goes in `components`

**Reusable React components ONLY.**

✅ **PUT HERE:**
- Presentational components
- UI components (buttons, cards)
- Layout components
- Feature-specific components

❌ **DO NOT PUT HERE:**
- Page components (go in app/)
- Business logic
- API calls
- Type definitions

```typescript
// ✅ CORRECT: components/container/container-card.tsx
export function ContainerCard({ container }: { container: Container }) {
  return <div>{container.name}</div>;
}

// ❌ WRONG: This has business logic!
export function ContainerCard({ container }) {
  const canEdit = container.status !== 'archived'; // Business logic!
}
```

---

## 11. What Goes in `app`

**Next.js application routes and pages.**

### Structure:
- Page components in route folders
- Layout components
- Route-specific logic

✅ **PUT HERE:**
- Page components
- Route layouts
- Metadata exports
- Route handlers

❌ **DO NOT PUT HERE:**
- Reusable components (use components/)
- Business logic (use lib/utils)
- Hooks (use lib/hooks)

```typescript
// ✅ CORRECT: app/containers/page.tsx
import { ContainerList } from '@/components/container/container-list';

export default function ContainersPage() {
  return <ContainerList />;
}
```

---

## The Decision Tree

When you have a piece of code, ask these questions in order:

1. **Is it a Zod schema?** → `lib/schemas`
2. **Is it a type derived from schemas?** → `lib/types`
3. **Is it a shared constant?** → `lib/constants`
4. **Is it a Convex function?** → `convex/[domain]/[queries|mutations|actions].ts`
5. **Is it the database schema?** → `convex/schema.ts`
6. **Is it a custom error class?** → `lib/errors`
7. **Is it a utility function?** → `lib/utils`
8. **Is it a React hook?** → `lib/hooks`
9. **Is it UI state?** → `lib/stores`
10. **Is it a reusable component?** → `components`
11. **Is it a page?** → `app/[route]`

---

## Common Mistakes to Avoid

### ❌ Creating types instead of deriving from schemas

```typescript
// WRONG
export type Container = { id: string; name: string };

// CORRECT
export const ContainerSchema = z.object({
  id: z.string(),
  name: z.string()
});
export type Container = z.infer<typeof ContainerSchema>;
```

### ❌ Putting business logic in components

```typescript
// WRONG: components/container-card.tsx
export function ContainerCard({ container }) {
  if (container.type === 'investigation') { // Business logic!
    // ...
  }
}

// CORRECT: Extract to lib/utils or handle in Convex
export function ContainerCard({ container, canEdit }) {
  // Component just renders based on props
}
```

### ❌ Defining schemas inline

```typescript
// WRONG: convex/containers/mutations.ts
const schema = z.object({ name: z.string() }); // Inline schema!

// CORRECT: Import from lib/schemas
import { CreateContainerSchema } from '@/lib/schemas/container';
```

### ❌ Mixing Convex validators with Zod schemas

```typescript
// WRONG: Don't mix validation systems
export const createContainer = mutation({
  args: CreateContainerSchema, // Can't use Zod here!
  handler: async (ctx, args) => {},
});

// CORRECT: Use Convex validators in args, Zod in handler
export const createContainer = mutation({
  args: { name: v.string() },
  handler: async (ctx, args) => {
    const validated = CreateContainerSchema.parse(args);
  },
});
```

### ❌ Creating unnecessary abstractions

```typescript
// WRONG: Wrapper for no reason
export const ContainerService = {
  create: (data) => createContainer(data)
};

// CORRECT: Just use the hook directly
import { useCreateContainer } from '@/lib/hooks/use-container';
```

---

## The Litmus Test

If you're still unsure, ask yourself:

1. **"What is the purpose of this code?"** - The answer tells you where it goes
2. **"Is this a schema or a type?"** - Schema = `lib/schemas`, Type = `lib/types`
3. **"Is this frontend or backend?"** - Frontend = `lib/`, `components/`, Backend = `convex/`
4. **"Is this reusable or specific?"** - Reusable = `lib/` or `components/`, Specific = inline
5. **"Could this exist without React/Next.js?"** - Yes = `lib/utils`, No = `components/` or `app/`

---

## File Naming Conventions

### Convex Functions
```
convex/
├── [domain]/
│   ├── queries.ts      # Read operations
│   ├── mutations.ts    # Write operations
│   └── actions.ts      # External API calls
```

### Library Code
```
lib/
├── schemas/
│   └── [domain].ts     # Zod schemas
├── types/
│   └── [domain].ts     # Derived types
├── hooks/
│   └── use-[feature].ts # React hooks
├── stores/
│   └── [store-name].ts  # Zustand stores
├── utils/
│   └── [utility].ts     # Utility functions
└── errors/
    └── [domain].ts      # Error classes
```

### Components
```
components/
├── ui/                  # Generic UI components
│   └── button.tsx
└── [feature]/          # Feature-specific components
    └── [component].tsx
```

## Summary

This single-repository structure with Convex simplifies the original monorepo patterns while maintaining:
- **Type safety** through Zod schemas
- **Clear separation** of concerns
- **Predictable structure** where code location is obvious
- **Real-time capabilities** through Convex
- **Functional programming** principles throughout

Every piece of code has ONE correct location. Follow these rules and your codebase will remain organized and maintainable.