import { Component, type ReactNode } from "react";
import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@/features/core/ui/coss/alert";
import { Button } from "@/features/core/ui/coss/button";
import { CircleXIcon } from "@/features/icons/ui";

/**
 * It renders outside UIFrontendAppProvider, so the message uses only parts
 * that need no app context.
 */
export class PageToolsErrorBoundary extends Component<
  {
    children: ReactNode;
    onRuntimeError: (error: unknown) => void;
  },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: unknown): void {
    this.props.onRuntimeError(error);
  }

  private readonly retry = (): void => {
    this.setState({ hasError: false });
  };

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    // The mount has no size and lets clicks through to the page. An Alert is
    // see-through, so it gets a surface that hides the page.
    return (
      <div className="pointer-events-auto fixed inset-x-4 top-4 mx-auto max-w-sm rounded-xl bg-popover shadow-lg/5">
        <Alert variant="error">
          <CircleXIcon aria-hidden="true" />
          <AlertDescription>The page tools stopped working.</AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={this.retry}>
              Retry
            </Button>
          </AlertAction>
        </Alert>
      </div>
    );
  }
}
