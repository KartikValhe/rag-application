import React from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "./AuthContext";
import { Spinner } from "@/components/ui";
import { isStudentOnly, STUDENT_CHAT_PATH } from "./landing";

// The app root "/". Order of the checks (the same order the other guards use): the session is still loading, then whether the
// visitor is signed in, then the role. Everybody except a signed-in student goes to the login page, exactly as "/" always did
// (PublicRoute then forwards a signed-in teacher or admin to their page). A student goes straight to the chat page. Both are
// replace redirects, so the Back button does not return to "/" and loop.
export const RootRedirect: React.FC = () => {
  const { user, isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <Spinner size="lg" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  if (isStudentOnly(user)) {
    return <Navigate to={STUDENT_CHAT_PATH} replace />;
  }

  return <Navigate to="/login" replace />;
};
