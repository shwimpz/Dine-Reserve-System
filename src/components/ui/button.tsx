import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

const variants = cva(
  "inline-flex items-center justify-center gap-4 rounded-xl font-semibold transition-colors cursor-pointer min-h-12 px-6",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-[#82351f]",
        outline: "border border-current hover:bg-white/10",
      },
    },
    defaultVariants: { variant: "default" },
  },
);
export function Button({
  className,
  variant,
  asChild = false,
  ...props
}: ComponentProps<"button"> & VariantProps<typeof variants> & { asChild?: boolean }) {
  const Tag = asChild ? Slot : "button";
  return <Tag className={cn(variants({ variant }), className)} {...props} />;
}
