# Architecture Patterns for Convex-Based Application

## Overview

This guide defines patterns for every layer of the application stack, from Convex backend functions to frontend components. All patterns follow functional programming principles, adapted for a single-repository structure with Convex as the backend.

## Core Rules

1. **No Classes**: Everything is a function or function factory
2. **No Logic in Components**: React components only handle presentation
3. **Pure Functions**: Business logic is pure and testable where possible
4. **Context Pattern**: Auth/org context passed separately from business data
5. **Type Safety**: Zod schemas are the source of truth, types ONLY derived from schemas

## ABSOLUTE RULE: Schema and Type Location

### **100% of schemas go in `lib/schemas`**
### **100% of types are derived from schemas in `lib/types`**
### **0% of domains have inline schemas or types**

```typescript
// ❌ ABSOLUTELY FORBIDDEN - Inline schemas/types
convex/container/container.schema.ts  // NEVER!
convex/container/container.types.ts   // NEVER!
components/container/types.ts        // NEVER!

// ✅ THE ONLY CORRECT WAY
// Step 1: Define schema in lib/schemas
lib/schemas/container.ts
export const CreateContainerSchema = z.object({
  name: z.string(),
  type: z.enum(['investigation', 'cost_assessment'])
});

// Step 2: Derive type in lib/types
lib/types/container.ts
import { CreateContainerSchema } from '@/lib/schemas/container';
export type CreateContainerInput = z.infer<typeof CreateContainerSchema>;

// Step 3: Import in Convex function
convex/containers/mutations.ts
import type { CreateContainerInput } from '@/lib/types/container';
```

**NO EXCEPTIONS. NO MANUAL TYPE DEFINITIONS. EVER.**

---

## Context Pattern

### Purpose
Separate authentication/organization context from business data to maintain clean, reusable schemas.

### Implementation with Convex

```typescript
// lib/types/context.ts
export type CreateContext = {
  userId: string;  // Maps to created_by
  orgId: string;
};

export type UpdateContext = {
  userId: string;  // Maps to updated_by
  orgId: string;
  requestingOrgId?: string;  // For verification
};

// lib/schemas/entity.ts
export const CreateEntityInputSchema = z.object({
  type: EntityTypeSchema,
  metadata: z.object({}).optional(),
  // NO context fields here!
});

// lib/types/entity.ts
export type CreateEntityInput = z.infer<typeof CreateEntityInputSchema>;

// convex/entities/mutations.ts
import { v } from "convex/values";
import { mutation } from "../_generated/server";
import type { CreateEntityInput, CreateContext } from '@/lib/types';

export const createEntity = mutation({
  args: {
    type: v.string(),
    metadata: v.optional(v.object({})),
  },
  handler: async (ctx, args) => {
    // Extract context from Convex auth
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Unauthorized");
    
    const context: CreateContext = {
      userId: identity.subject,
      orgId: identity.orgId || 'default',
    };
    
    // Validate input with Zod
    const validated = CreateEntityInputSchema.parse(args);
    
    // Business logic with context
    const entityId = await ctx.db.insert("entities", {
      ...validated,
      created_by: context.userId,
      org_id: context.orgId,
      created_at: Date.now(),
    });
    
    return entityId;
  },
});
```

### Benefits
- Schemas remain pure and reusable
- Context is handled consistently
- Type safety across the stack
- Clear separation of concerns

---

## Backend Patterns (Convex)

### 1. Convex Functions Organization

**Purpose**: Organize backend logic by domain

**Location**: `convex/[domain]`

**Structure**: Separate files for queries, mutations, and actions

```typescript
// convex/containers/queries.ts
import { query } from "../_generated/server";
import { v } from "convex/values";

export const getContainer = query({
  args: { id: v.id("containers") },
  handler: async (ctx, args) => {
    const container = await ctx.db.get(args.id);
    if (!container) throw new Error("Container not found");
    
    // Check permissions
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Unauthorized");
    
    return container;
  },
});

export const listContainers = query({
  args: {
    status: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Unauthorized");
    
    let query = ctx.db.query("containers")
      .withIndex("by_org", (q) => q.eq("org_id", identity.orgId));
    
    if (args.status) {
      query = query.filter((q) => q.eq(q.field("status"), args.status));
    }
    
    return await query.take(args.limit || 10);
  },
});
```

```typescript
// convex/containers/mutations.ts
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
    // Validate with Zod schema
    const validated = CreateContainerSchema.parse(args);
    
    // Get auth context
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Unauthorized");
    
    // Business validation
    if (validated.type === 'investigation') {
      // Check user has investigation permissions
      const user = await ctx.db.query("users")
        .withIndex("by_clerk_id", (q) => q.eq("clerk_id", identity.subject))
        .first();
      
      if (!user?.can_investigate) {
        throw new Error("User cannot create investigations");
      }
    }
    
    // Create container
    const containerId = await ctx.db.insert("containers", {
      ...validated,
      created_by: identity.subject,
      org_id: identity.orgId || 'default',
      created_at: Date.now(),
      status: 'draft',
    });
    
    return containerId;
  },
});
```

```typescript
// convex/containers/actions.ts
import { action } from "../_generated/server";
import { v } from "convex/values";
import { api } from "../_generated/api";

export const processContainerDocuments = action({
  args: { containerId: v.id("containers") },
  handler: async (ctx, args) => {
    // Actions can call external APIs
    const container = await ctx.runQuery(api.containers.queries.getContainer, {
      id: args.containerId,
    });
    
    // Process with external service
    const response = await fetch("https://api.example.com/process", {
      method: "POST",
      body: JSON.stringify({ container }),
    });
    
    const result = await response.json();
    
    // Update container with results
    await ctx.runMutation(api.containers.mutations.updateContainer, {
      id: args.containerId,
      processing_result: result,
    });
    
    return result;
  },
});
```

### 2. Business Logic Patterns

**Purpose**: Keep business logic organized and testable

**Location**: Within Convex handlers or extracted to `lib/utils`

```typescript
// lib/utils/container-rules.ts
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

// convex/containers/mutations.ts
import { validateContainerTransition } from '@/lib/utils/container-rules';

export const updateContainerStatus = mutation({
  args: {
    id: v.id("containers"),
    status: v.string(),
  },
  handler: async (ctx, args) => {
    const container = await ctx.db.get(args.id);
    if (!container) throw new Error("Container not found");
    
    // Use extracted business logic
    if (!validateContainerTransition(container.status, args.status)) {
      throw new Error(`Cannot transition from ${container.status} to ${args.status}`);
    }
    
    await ctx.db.patch(args.id, {
      status: args.status,
      updated_at: Date.now(),
    });
  },
});
```

### 3. Error Handling

**Purpose**: Consistent error handling across Convex functions

**Location**: `lib/errors`

```typescript
// lib/errors/container.ts
export class ContainerNotFoundError extends Error {
  constructor(id: string) {
    super(`Container ${id} not found`);
    this.name = 'ContainerNotFoundError';
  }
}

export class UnauthorizedError extends Error {
  constructor(action: string) {
    super(`Unauthorized to ${action}`);
    this.name = 'UnauthorizedError';
  }
}

// convex/containers/queries.ts
import { ContainerNotFoundError } from '@/lib/errors/container';

export const getContainer = query({
  args: { id: v.id("containers") },
  handler: async (ctx, args) => {
    const container = await ctx.db.get(args.id);
    if (!container) {
      throw new ContainerNotFoundError(args.id);
    }
    return container;
  },
});
```

---

## Shared Patterns

### 4. Schemas (Source of Truth)

**Purpose**: Runtime validation - defines all data structures

**Location**: `lib/schemas`

**Rule**: Zod schemas ONLY - no type exports

```typescript
// lib/schemas/container.ts
import { z } from 'zod';

// Base schemas
export const ContainerStatusSchema = z.enum(['draft', 'active', 'completed', 'archived']);

export const CreateContainerSchema = z.object({
  name: z.string().min(1).max(255),
  type: z.enum(['investigation', 'cost_assessment', 'document_review']),
  description: z.string().optional(),
});

export const UpdateContainerSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  description: z.string().optional(),
  status: ContainerStatusSchema.optional(),
});

export const ContainerSchema = z.object({
  _id: z.string(),
  name: z.string(),
  type: z.enum(['investigation', 'cost_assessment', 'document_review']),
  status: ContainerStatusSchema,
  created_at: z.number(),
  updated_at: z.number(),
  created_by: z.string(),
  org_id: z.string(),
});

// ❌ WRONG: Don't export types from schema files
// export type Container = z.infer<typeof ContainerSchema>;
```

### 5. Types

**Purpose**: ALL shared TypeScript types including those derived from schemas

**Location**: `lib/types`

**Rule**: Import schemas and derive types using z.infer

```typescript
// lib/types/container.ts
import { z } from 'zod';
import { 
  ContainerSchema,
  CreateContainerSchema,
  UpdateContainerSchema,
  ContainerStatusSchema 
} from '@/lib/schemas/container';

// Types derived from schemas
export type Container = z.infer<typeof ContainerSchema>;
export type CreateContainerInput = z.infer<typeof CreateContainerSchema>;
export type UpdateContainerInput = z.infer<typeof UpdateContainerSchema>;
export type ContainerStatus = z.infer<typeof ContainerStatusSchema>;

// lib/types/api.ts
export type ActionResult<T> =
  | { success: true; data: T }
  | { success: false; error: string; validationErrors?: unknown };

export type PaginatedResult<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};
```

---

## Frontend Patterns

### 6. Hooks

**Purpose**: Reusable React logic for Convex queries and mutations

**Location**: `lib/hooks`

**Rule**: Wrap Convex hooks with business logic

```typescript
// lib/hooks/use-container.ts
import { useQuery, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";

export const useContainer = (containerId: Id<"containers"> | null) => {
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

export const useContainers = (filters?: { status?: string }) => {
  const containers = useQuery(api.containers.queries.listContainers, {
    status: filters?.status,
  });
  
  return {
    containers: containers ?? [],
    isLoading: containers === undefined,
  };
};

export const useCreateContainer = () => {
  const createMutation = useMutation(api.containers.mutations.createContainer);
  
  return {
    createContainer: async (input: CreateContainerInput) => {
      try {
        const id = await createMutation(input);
        return { success: true, data: id };
      } catch (error) {
        return { 
          success: false, 
          error: error instanceof Error ? error.message : 'Unknown error' 
        };
      }
    },
  };
};
```

### 7. Zustand Stores

**Purpose**: Client-side UI state management only

**Location**: `lib/stores`

**Rule**: UI state that doesn't need persistence

```typescript
// lib/stores/ui.ts
import { create } from 'zustand';

interface UIState {
  sidebarOpen: boolean;
  selectedContainerId: string | null;
  workflowPanelOpen: boolean;
  // Actions
  toggleSidebar: () => void;
  selectContainer: (id: string | null) => void;
  toggleWorkflowPanel: () => void;
}

export const useUIStore = create<UIState>((set) => ({
  sidebarOpen: true,
  selectedContainerId: null,
  workflowPanelOpen: false,

  toggleSidebar: () => set((state) => ({
    sidebarOpen: !state.sidebarOpen
  })),

  selectContainer: (id) => set({
    selectedContainerId: id
  }),

  toggleWorkflowPanel: () => set((state) => ({
    workflowPanelOpen: !state.workflowPanelOpen
  }))
}));
```

### 8. Components

**Purpose**: Reusable UI components

**Location**: `components`

**Rule**: Pure components with props, no business logic

```typescript
// components/container/container-list.tsx
import { useContainers, useCreateContainer } from '@/lib/hooks/use-container';
import { ContainerCard } from './container-card';
import { Button } from '@/components/ui/button';

export function ContainerList({ status }: { status?: string }) {
  const { containers, isLoading } = useContainers({ status });
  const { createContainer } = useCreateContainer();

  const handleCreate = async () => {
    const result = await createContainer({
      name: 'New Container',
      type: 'investigation',
    });
    
    if (!result.success) {
      console.error(result.error);
    }
  };

  if (isLoading) return <div>Loading...</div>;

  return (
    <div>
      <Button onClick={handleCreate}>Create Container</Button>
      {containers.map(container => (
        <ContainerCard key={container._id} container={container} />
      ))}
    </div>
  );
}
```

---

## File Organization Summary

```
playday-01-starter/
├── app/                    # Next.js app directory
│   ├── layout.tsx
│   ├── page.tsx
│   └── [routes]/          # Route pages
├── components/            # React components
│   ├── ui/               # Reusable UI components
│   └── [feature]/        # Feature-specific components
├── convex/               # Backend functions
│   ├── schema.ts         # Convex database schema
│   ├── _generated/       # Auto-generated files
│   └── [domain]/         # Domain-specific functions
│       ├── queries.ts    # Read operations
│       ├── mutations.ts  # Write operations
│       └── actions.ts    # External API calls
├── lib/                  # Shared library code
│   ├── schemas/          # Zod schemas (source of truth)
│   ├── types/            # TypeScript types (derived)
│   ├── constants/        # Shared constants
│   ├── hooks/            # React hooks
│   ├── stores/           # Zustand stores
│   ├── utils/            # Utility functions
│   └── errors/           # Custom error classes
└── docs/                 # Documentation
```

## Why These Patterns?

1. **No dependency injection**: Simpler code, just import what you need
2. **Functional everywhere**: Easier to test, compose, and reason about
3. **Type safety**: Zod schemas ensure runtime safety
4. **Real-time first**: Convex handles real-time updates automatically
5. **Clear boundaries**: Each layer has a specific purpose
6. **Pure business logic**: Business rules are testable
7. **Direct imports**: No complexity, just import what you need