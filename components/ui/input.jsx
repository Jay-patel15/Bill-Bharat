"use client";
import { forwardRef, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export const Input = forwardRef(function Input({ className, type = "text", value, onChange, onFocus, onBlur, ...props }, ref) {
  const isNumber = type === "number";
  const isControlledNumber = isNumber && value !== undefined;
  const [text, setText] = useState(() => (value === null || value === undefined ? "" : String(value)));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!isControlledNumber) return;
    const ext = value === null || value === undefined ? "" : String(value);
    if (!focusedRef.current) {
      setText(ext);
      return;
    }
    const sameNumeric =
      (text === "" && (value === 0 || value === "0" || value === "")) ||
      (text !== "" && ext !== "" && Number(text) === Number(ext));
    if (!sameNumeric) {
      setText(ext);
    }
  }, [value, isControlledNumber]);

  const inputClass = cn(
    "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50",
    className
  );

  if (!isControlledNumber) {
    return (
      <input
        ref={ref}
        type={type}
        value={value}
        onChange={onChange}
        onFocus={(e) => {
          if (isNumber) try { e.target.select(); } catch {}
          onFocus?.(e);
        }}
        onBlur={onBlur}
        className={inputClass}
        {...props}
      />
    );
  }

  return (
    <input
      ref={ref}
      type="number"
      value={text}
      onChange={(e) => {
        if (e.target.validity?.badInput) return;
        setText(e.target.value);
        onChange?.(e);
      }}
      onFocus={(e) => {
        focusedRef.current = true;
        try { e.target.select(); } catch {}
        onFocus?.(e);
      }}
      onBlur={(e) => {
        focusedRef.current = false;
        setText(value === null || value === undefined ? "" : String(value));
        onBlur?.(e);
      }}
      className={inputClass}
      {...props}
    />
  );
});

export const Textarea = forwardRef(function Textarea({ className, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      className={cn(
        "flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50",
        className
      )}
      {...props}
    />
  );
});

export const Select = forwardRef(function Select({ className, children, ...props }, ref) {
  return (
    <select
      ref={ref}
      className={cn(
        "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50",
        className
      )}
      {...props}
    >
      {children}
    </select>
  );
});

export function Label({ className, ...props }) {
  return (
    <label
      className={cn("text-sm font-medium leading-none text-foreground/90", className)}
      {...props}
    />
  );
}

export function Field({ label, hint, error, children }) {
  return (
    <div className="space-y-1.5">
      {label ? <Label>{label}</Label> : null}
      {children}
      {hint && !error ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
