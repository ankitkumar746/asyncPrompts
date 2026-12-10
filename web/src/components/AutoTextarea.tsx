import { type ComponentProps, type Ref, useLayoutEffect, useRef } from 'react';

const NATIVE = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');

/**
 * A textarea that grows with its content. Uses CSS `field-sizing` where the
 * browser has it and measures scrollHeight where it does not.
 */
export function AutoTextarea({
  ref,
  value,
  ...props
}: Omit<ComponentProps<'textarea'>, 'ref'> & { ref?: Ref<HTMLTextAreaElement> | undefined }) {
  const local = useRef<HTMLTextAreaElement | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the text changes
  useLayoutEffect(() => {
    const el = local.current;
    if (NATIVE || !el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);

  return (
    <textarea
      {...props}
      value={value}
      ref={(el) => {
        local.current = el;
        if (typeof ref === 'function') ref(el);
        else if (ref) ref.current = el;
      }}
    />
  );
}
