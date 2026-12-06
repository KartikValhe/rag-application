import React from "react";
import { useParams, Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AppShell, PageHeader, NotFoundState } from "@/components/layout";
import {
  Badge,
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  Skeleton,
  LoadFailed,
} from "@/components/ui";
import { academicApi } from "@/features/academic/api/academicApi";
import { BookOpen, MessageSquare, ArrowLeft, Sparkles } from "lucide-react";
import { chatPathForClass } from "@/features/chat/page/chatPaths";

export const StudentClassDetailPage: React.FC = () => {
  const { classId } = useParams<{ classId: string }>();

  const { data: classes = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["myEnrolledClasses"],
    queryFn: () => academicApi.getMyClasses(),
  });

  if (isLoading) {
    return (
      <AppShell>
        <div className="space-y-6">
          <Skeleton className="h-12 w-1/3" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Skeleton className="h-48 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        </div>
      </AppShell>
    );
  }

  // A failed request must not read as "this class does not exist" (step 6b-15).
  if (isError) {
    return (
      <AppShell>
        <LoadFailed onRetry={() => void refetch()} />
      </AppShell>
    );
  }

  const currentClass = classes.find((c) => c.id === classId);

  // Security Rule: A class id the user doesn't belong to shows the friendly "not found" page (404),
  // NEVER "forbidden" (403), so class ids cannot be probed.
  if (!currentClass) {
    return (
      <AppShell>
        <NotFoundState
          title="Class Not Found (404)"
          description="The class you are looking for does not exist or you are not currently enrolled in it."
          homePath="/student/classes"
          homeLabel="Return to My Classes"
        />
      </AppShell>
    );
  }

  return (
    <AppShell>
      <PageHeader
        title={currentClass.name}
        description={`Student learning workspace for cohort ${currentClass.name} (${currentClass.kind}).`}
        breadcrumbs={[
          { label: "Student Portal", href: "/student/dashboard" },
          { label: "My Classes", href: "/student/classes" },
          { label: currentClass.name },
        ]}
        actions={
          <div className="flex items-center space-x-2">
            <Badge variant="primary" size="md" className="capitalize">
              {currentClass.kind}
            </Badge>
            <Link to="/student/classes">
              <button
                type="button"
                className="btn btn-outline text-xs inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>All Classes</span>
              </button>
            </Link>
          </div>
        }
      />

      <div className="space-y-8">
        {/* Enrolled Subjects Section */}
        <div>
          <div className="flex items-center space-x-2 mb-3">
            <BookOpen className="w-5 h-5 text-primary" />
            <h3 className="text-base font-semibold text-text">Enrolled Curriculum Subjects</h3>
          </div>

          {currentClass.subjects.length === 0 ? (
            <div className="p-6 rounded-xl border border-dashed border-border bg-surface text-center text-xs text-text-muted">
              No subjects have been linked to this class yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {currentClass.subjects.map((sub) => (
                <Card key={sub.id} className="bg-surface hover:border-primary/30 transition-colors">
                  <CardHeader>
                    <div className="flex items-center justify-between mb-1.5">
                      <div className="p-1.5 bg-primary/10 rounded-md text-primary">
                        <BookOpen className="w-4 h-4" />
                      </div>
                      {sub.code && (
                        <code className="font-mono text-xs font-bold text-text bg-surface-muted px-2 py-0.5 rounded border border-border">
                          {sub.code}
                        </code>
                      )}
                    </div>
                    <CardTitle className="text-sm font-semibold">{sub.name}</CardTitle>
                    <CardDescription className="text-xs">Active curriculum course</CardDescription>
                  </CardHeader>
                </Card>
              ))}
            </div>
          )}
        </div>

        {/* Study assistant (step 6b-6): a link into the chat page with THIS class preselected. Students see no document list. */}
        <div className="pt-6 border-t border-border">
          <Card className="border-border/80 bg-surface-muted/30">
            <CardHeader>
              <div className="flex items-center justify-between mb-2">
                <div className="p-2.5 bg-surface rounded-lg border border-border text-primary">
                  <MessageSquare className="w-5 h-5" />
                </div>
              </div>
              <CardTitle className="text-base">Study Assistant</CardTitle>
              <CardDescription>Ask questions about the course materials of this class.</CardDescription>
            </CardHeader>
            <CardContent>
              <Link
                to={chatPathForClass(currentClass.id)}
                className="btn btn-primary min-h-[44px] inline-flex items-center gap-2 text-sm"
              >
                <Sparkles className="w-4 h-4" aria-hidden="true" />
                <span>Ask about this class</span>
              </Link>
            </CardContent>
          </Card>
        </div>
      </div>
    </AppShell>
  );
};
