import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { api } from "../api.js";
import { useResource } from "../hooks.js";
import { AppShell } from "../components/layout.jsx";
import { EmptyState, Loading, StatCard, StatusPill } from "../components/ui.jsx";

function formatScore(value) {
  return Number(value || 0);
}

function hasEvaluation(sheet) {
  return Number(sheet.totals?.max || 0) > 0;
}

function courseLabel(sheet) {
  return sheet.course ? `${sheet.course.code} · ${sheet.course.title}` : "<Unassigned Course>";
}

function examLabel(sheet) {
  if (!sheet.exam) return "<Unassigned Exam>";
  return [sheet.exam.title, sheet.exam.session].filter(Boolean).join(" · ") || "<Unassigned Exam>";
}

const EXAM_TYPES = ["MST", "EST", "Quiz", "Auxillary"];
const SEMESTERS = ["ODD", "EVEN", "SUMMER"];

function academicSessionOptions() {
  const currentYear = academicStartYear();
  return Array.from({ length: 11 }, (_, index) => {
    const startYear = currentYear - 5 + index;
    return `${startYear}-${String(startYear + 1).slice(-2)}`;
  });
}

function academicStartYear() {
  const now = new Date();
  return now.getFullYear() - (now.getMonth() < 6 ? 1 : 0);
}

function currentAcademicSession() {
  const year = academicStartYear();
  return `${year}-${String(year + 1).slice(-2)}`;
}

export function FacultyDashboard({ user, onLogout }) {
  const { data, error } = useResource(() => api.facultyDashboard(user.id), [user.id]);

  async function resolve(id) {
    try {
      await api.updateDiscrepancy(id, "Resolved");
      window.location.reload();
    } catch (err) {
      alert(err.message);
    }
  }

  return (
    <AppShell role="faculty" user={user} onLogout={onLogout}>
      {error && <div className="error-text">{error}</div>}
      {!data && !error && <Loading />}
      {data && (
        <>
          <div className="page-header">
            <div>
              <h1>Welcome back, {user.name.split(" ").slice(-1)[0]}</h1>
              <div className="subtitle">{user.designation}</div>
            </div>
            <Link className="btn btn-primary" to="/faculty/upload">
              Process a sheet
            </Link>
          </div>

          <div className="stat-grid">
            <StatCard label="Sheets assigned" value={data.stats.sheetsAssigned} />
            <StatCard label="Awaiting verification" value={data.stats.awaitingVerification} />
            <StatCard label="Pending requests" value={data.stats.pendingRequests} tone="warn" />
            <StatCard label="Resolved this month" value={data.stats.resolvedThisMonth} tone="success" />
          </div>

          <h3 className="section-title">Pending discrepancy requests</h3>
          {data.pendingDiscrepancies.length === 0 ? (
            <EmptyState>No pending requests.</EmptyState>
          ) : (
            <div className="panel">
              {data.pendingDiscrepancies.slice(0, 6).map((item) => (
                <div className="panel-row" key={item.id}>
                  <div className="grow">
                    <div className="title">
                      {item.studentName} - {item.question}
                    </div>
                    <div className="meta">
                      {item.course?.code} · Booklet {item.sheetId} · Submitted {item.createdAt}
                    </div>
                  </div>
                  <StatusPill status={item.status} />
                  <button className="btn btn-outline" onClick={() => resolve(item.id)}>
                    Mark resolved
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </AppShell>
  );
}

export function FacultySheets({ user, onLogout }) {
  const { data, error, setData } = useResource(() => api.facultySheets(user.id), [user.id]);
  const { data: unassigned, error: unassignedError, setData: setUnassigned } = useResource(
    () => api.facultyUnassignedSheets(user.id),
    [user.id]
  );
  const { data: exams } = useResource(() => api.exams(), []);
  const { data: coursesData } = useResource(() => api.courses(), []);
  const courses = coursesData || [];
  const { data: users } = useResource(() => api.users(), []);
  const students = useMemo(() => (users || []).filter((member) => member.role === "student"), [users]);
  const [assignmentTargets, setAssignmentTargets] = useState({});
  const [courseTargets, setCourseTargets] = useState({});
  const [examTargets, setExamTargets] = useState({});
  const [quizReview, setQuizReview] = useState(null);
  const [quizAnswers, setQuizAnswers] = useState({});
  const [sheetVisibility, setSheetVisibility] = useState("all");
  const [selectedSheets, setSelectedSheets] = useState([]);
  const [deletingSheets, setDeletingSheets] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deleteMessage, setDeleteMessage] = useState("");

  function selectSheet(id, checked) {
    setSelectedSheets((current) => checked ? [...current, id] : current.filter((item) => item !== id));
  }

  function selectSection(sheets, checked) {
    const sectionIds = new Set(sheets.map((sheet) => sheet.id));
    setSelectedSheets((current) => [...current.filter((id) => !sectionIds.has(id)), ...(checked ? sectionIds : [])]);
  }

  async function deleteSheets(allUnassigned = false) {
    const count = allUnassigned ? unassigned.length : selectedSheets.length;
    if (!count) return;
    const target = allUnassigned ? `ALL unassigned sheets (currently ${count})` : `${count} selected sheet(s)`;
    if (!window.confirm(`Permanently delete ${target}? Related complaints, discrepancies, OCR records, and unshared generated PDFs will also be deleted. This cannot be undone.`)) return;
    setDeletingSheets(true);
    setDeleteError("");
    setDeleteMessage("");
    try {
      const result = await api.deleteSheets(user.id, allUnassigned ? { allUnassigned: true } : { sheetIds: selectedSheets });
      const removed = new Set(result.sheetIds);
      setData((current) => current?.filter((sheet) => !removed.has(sheet.id)) || current);
      setUnassigned((current) => current?.filter((sheet) => !removed.has(sheet.id)) || current);
      setSelectedSheets((current) => current.filter((id) => !removed.has(id)));
      setQuizReview((current) => removed.has(current?.sheetId) ? null : current);
      setDeleteMessage(`Deleted ${result.deleted} sheet(s) and their unshared generated PDFs.`);
      if (result.fileErrors?.length) setDeleteError(`Some PDF files could not be deleted: ${result.fileErrors.map((item) => `${item.file} (${item.error})`).join(", ")}`);
    } catch (err) {
      setDeleteError(err.message);
    } finally {
      setDeletingSheets(false);
    }
  }

  async function openQuizReview(sheet) {
    try { setQuizReview({ sheetId: sheet.id, result: await api.quiz(user.id, sheet.id) }); setQuizAnswers({}); }
    catch (err) { alert(err.message); }
  }

  async function saveQuizReview() {
    try { await api.reviewQuiz(user.id, quizReview.sheetId, quizAnswers); setQuizReview(null); }
    catch (err) { alert(err.message); }
  }

  async function publish(sheetId) {
    try {
      await api.publishSheet(sheetId);
      window.location.reload();
    } catch (err) {
      alert(err.message);
    }
  }

  async function assignExistingSheet(sheet) {
    const selectedStudentId = assignmentTargets[sheet.id];
    if (!selectedStudentId) {
      alert("Choose a student first.");
      return;
    }
    try {
      await api.assignSheet(user.id, {
        sheetId: sheet.id,
        studentId: selectedStudentId,
        fileName: sheet.fileName,
        pdfName: sheet.fileName,
        pdfUrl: sheet.fileUrl,
        examId: selectedExamId(sheet),
        sourceType: sheet.sourceType || "pdf",
      });
      window.location.reload();
    } catch (err) {
      alert(err.message);
    }
  }

  function selectedCourseId(sheet) {
    return courseTargets[sheet.id] ?? sheet.exam?.courseId ?? "";
  }

  function selectedExamId(sheet) {
    return examTargets[sheet.id] ?? sheet.examId ?? "";
  }

  function sheetExams(sheet) {
    const courseId = selectedCourseId(sheet);
    return courseId ? (exams || []).filter((exam) => exam.courseId === courseId) : [];
  }

  function setSheetCourse(sheet, courseId) {
    setCourseTargets((current) => ({ ...current, [sheet.id]: courseId }));
    setExamTargets((current) => ({ ...current, [sheet.id]: "" }));
  }

  async function saveSheetExam(sheet) {
    try {
      await api.updateSheetExam(user.id, sheet.id, selectedExamId(sheet));
      window.location.reload();
    } catch (err) {
      alert(err.message);
    }
  }

  return (
    <AppShell role="faculty" user={user} onLogout={onLogout}>
      <div className="page-header">
        <div>
          <h1>Answer Sheet Management</h1>
          <div className="subtitle">All sheets currently tracked by the evaluation workflow.</div>
        </div>
        <Link className="btn btn-primary" to="/faculty/upload">
          Upload / Process
        </Link>
      </div>

      <div className="field" style={{ maxWidth: 260 }}>
        <label htmlFor="sheet-visibility">Show sheets</label>
        <select id="sheet-visibility" value={sheetVisibility} onChange={(event) => { setSheetVisibility(event.target.value); setSelectedSheets([]); }}>
          <option value="all">Assigned and unassigned</option>
          <option value="assigned">Assigned only</option>
          <option value="unassigned">Unassigned only</option>
          <option value="none">Hide both</option>
        </select>
      </div>

      {error && <div className="error-text">{error}</div>}
      {deleteError && <div className="error-text">{deleteError}</div>}
      {deleteMessage && <div className="success-text">{deleteMessage}</div>}
      {selectedSheets.length > 0 && <div className="row-actions"><span>{selectedSheets.length} selected</span><button type="button" className="btn btn-outline" disabled={deletingSheets} onClick={() => deleteSheets(false)}>{deletingSheets ? "Deleting…" : "Delete selected sheets"}</button></div>}
      {quizReview && <section className="panel pad-20"><h3>Review quiz answers — {quizReview.sheetId}</h3>{quizReview.result.questions.length === 0 ? <p>No answers available.</p> : quizReview.result.questions.map((question) => <div className="panel-row" key={question.question_number}><strong>Question {question.question_number}{question.review_required ? " — review required" : ""}</strong>{question.crop_data_url && <img src={question.crop_data_url} alt={`Answer crop for question ${question.question_number}`} style={{ maxWidth: 180, maxHeight: 100 }} />}<span>OCR: {question.raw_ocr_text || "unrecognized"} ({question.confidence == null ? "unknown" : Math.round(question.confidence * 100) + "%"})</span><select aria-label={`Answer for question ${question.question_number}`} value={quizAnswers[question.question_number] ?? (question.review_required ? "" : question.option || "")} onChange={(event) => setQuizAnswers((current) => ({ ...current, [question.question_number]: event.target.value }))}><option value="">Choose answer</option>{["A", "B", "C", "D"].map((option) => <option key={option}>{option}</option>)}</select></div>)}<div className="row-actions"><button className="btn btn-primary" onClick={saveQuizReview}>Save review</button><button className="btn btn-outline" onClick={() => setQuizReview(null)}>Close</button></div></section>}
      {unassignedError && <div className="error-text">{unassignedError}</div>}
      {!data && !error && <Loading />}
      {sheetVisibility !== "assigned" && sheetVisibility !== "none" && unassigned && (
        <>
          <h3 className="section-title">Unassigned sheets</h3>
          {unassigned.length === 0 ? (
            <EmptyState>No unassigned sheets right now.</EmptyState>
          ) : (
            <div className="panel">
              <div className="panel-row"><label><input type="checkbox" checked={unassigned.every((sheet) => selectedSheets.includes(sheet.id))} onChange={(event) => selectSection(unassigned, event.target.checked)} disabled={deletingSheets} /> Select all unassigned</label><button type="button" className="btn btn-outline" disabled={deletingSheets} onClick={() => deleteSheets(true)}>Delete all unassigned sheets</button></div>
              {unassigned.map((sheet) => (
                <div className="panel-row" key={sheet.id}>
                  <input type="checkbox" aria-label={`Select unassigned sheet ${sheet.id}`} checked={selectedSheets.includes(sheet.id)} onChange={(event) => selectSheet(sheet.id, event.target.checked)} disabled={deletingSheets} />
                  <div className="grow">
                    <div className="title">{sheet.fileName || sheet.id}</div>
                    <div className="meta">
                      {sheet.createdAt} · {sheet.sourceType || "pdf"} · {sheet.fileUrl || "No file"}
                    </div>
                  </div>
                  <div className="field" style={{ minWidth: 240, marginBottom: 0 }}>
                    <select
                      value={assignmentTargets[sheet.id] || ""}
                      onChange={(event) =>
                        setAssignmentTargets((current) => ({ ...current, [sheet.id]: event.target.value }))
                      }
                    >
                      <option value="">Select a student…</option>
                      {students.map((student) => (
                        <option key={student.id} value={student.id}>
                          {student.id} - {student.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field" style={{ minWidth: 180, marginBottom: 0 }}>
                    <select
                      aria-label="Course"
                      value={selectedCourseId(sheet)}
                      onChange={(event) => setSheetCourse(sheet, event.target.value)}
                    >
                      <option value="">Select a course…</option>
                      {courses.map((course) => (
                        <option key={course.id} value={course.id}>
                          {course.code} - {course.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field" style={{ minWidth: 200, marginBottom: 0 }}>
                    <select
                      aria-label="Examination"
                      value={selectedExamId(sheet)}
                      disabled={!selectedCourseId(sheet)}
                      onChange={(event) =>
                        setExamTargets((current) => ({ ...current, [sheet.id]: event.target.value }))
                      }
                    >
                      <option value="">Select an examination…</option>
                      {sheetExams(sheet).map((exam) => (
                        <option key={exam.id} value={exam.id}>
                          {exam.title} ({exam.session})
                        </option>
                      ))}
                    </select>
                  </div>
                  <button className="btn btn-primary" onClick={() => assignExistingSheet(sheet)}>
                    Assign
                  </button>
                  {sheet.fileUrl && <Link className="btn btn-outline" to={`/faculty/sheets/${sheet.id}/view`}>Open viewer</Link>}
                  {sheet.hasQuizExtraction && <><button className="btn btn-outline" onClick={() => openQuizReview(sheet)}>Review answers</button><a className="btn btn-outline" href={`/api/faculty/${user.id}/sheets/${sheet.id}/quiz.jsonl`}>Download JSONL</a></>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {sheetVisibility !== "unassigned" && sheetVisibility !== "none" && data && data.length > 0 && <h3 className="section-title">Assigned answer sheets</h3>}
      {sheetVisibility !== "unassigned" && sheetVisibility !== "none" && data && data.length === 0 && <EmptyState>No sheets yet.</EmptyState>}
      {sheetVisibility !== "unassigned" && sheetVisibility !== "none" && data && data.length > 0 && (
        <div className="panel">
          <div className="panel-row"><label><input type="checkbox" checked={data.every((sheet) => selectedSheets.includes(sheet.id))} onChange={(event) => selectSection(data, event.target.checked)} disabled={deletingSheets} /> Select all assigned</label></div>
          {data.map((sheet) => (
            <div className="panel-row" key={sheet.id}>
              <input type="checkbox" aria-label={`Select assigned sheet ${sheet.id}`} checked={selectedSheets.includes(sheet.id)} onChange={(event) => selectSheet(sheet.id, event.target.checked)} disabled={deletingSheets} />
              <div className="grow">
                <div className="title">
                  {courseLabel(sheet)}, {examLabel(sheet)}
                </div>
                <div className="meta">
                  {[sheet.studentName || "Unknown student", sheet.id].join(" · ")}
                </div>
              </div>
              <div className="score-block">
                <div className="score">
                  {hasEvaluation(sheet)
                    ? `${formatScore(sheet.totals.current)}/${formatScore(sheet.totals.max)}`
                    : "Not evaluated"}
                </div>
                <div className="meta">{sheet.published ? "Published" : "Draft"}</div>
              </div>
              <div className="field" style={{ minWidth: 180, marginBottom: 0 }}>
                <select
                  aria-label="Course"
                  value={selectedCourseId(sheet)}
                  onChange={(event) => setSheetCourse(sheet, event.target.value)}
                >
                  <option value="">Select a course…</option>
                  {courses.map((course) => (
                    <option key={course.id} value={course.id}>
                      {course.code} - {course.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field" style={{ minWidth: 200, marginBottom: 0 }}>
                <select
                  aria-label="Examination"
                  value={selectedExamId(sheet)}
                  disabled={!selectedCourseId(sheet)}
                  onChange={(event) =>
                    setExamTargets((current) => ({ ...current, [sheet.id]: event.target.value }))
                  }
                >
                  <option value="">Select an examination…</option>
                  {sheetExams(sheet).map((exam) => (
                    <option key={exam.id} value={exam.id}>
                      {exam.title} ({exam.session})
                    </option>
                  ))}
                </select>
              </div>
              <button className="btn btn-outline" onClick={() => saveSheetExam(sheet)}>
                Save course/exam
              </button>
              {sheet.fileUrl && (
                <Link className="btn btn-outline" to={`/faculty/sheets/${sheet.id}/view`}>
                  Open viewer
                </Link>
              )}
              {sheet.hasQuizExtraction && <><button className="btn btn-outline" onClick={() => openQuizReview(sheet)}>Review answers</button><a className="btn btn-outline" href={`/api/faculty/${user.id}/sheets/${sheet.id}/quiz.jsonl`}>Download JSONL</a></>}
              {!sheet.published && (
                <button className="btn btn-primary" onClick={() => publish(sheet.id)}>
                  Publish
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </AppShell>
  );
}

export function FacultyCourses({ user, onLogout }) {
  const { data: coursesData, error } = useResource(() => api.facultyCourses(user.id), [user.id]);
  const courses = coursesData || [];
  const [courseCode, setCourseCode] = useState("");
  const [courseTitle, setCourseTitle] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");
  const relevantCourses = courses.filter((course) => course.tagged);

  async function addCourse(event) {
    event.preventDefault();
    setActionError("");
    setActionSuccess("");
    try {
      const created = await api.createCourse(user.id, { code: courseCode, title: courseTitle });
      setCourseCode("");
      setCourseTitle("");
      setActionSuccess(`Added and tagged ${created.code}.`);
      window.setTimeout(() => window.location.reload(), 500);
    } catch (err) {
      setActionError(err.message);
    }
  }

  async function updateTag(course) {
    setActionError("");
    setActionSuccess("");
    try {
      if (course.tagged) {
        await api.removeCourseTag(user.id, course.id);
        setActionSuccess(`Removed ${course.code} from your relevant courses.`);
      } else {
        await api.addCourseTag(user.id, course.id);
        setActionSuccess(`Added ${course.code} to your relevant courses.`);
      }
      window.setTimeout(() => window.location.reload(), 500);
    } catch (err) {
      setActionError(err.message);
    }
  }

  return (
    <AppShell role="faculty" user={user} onLogout={onLogout}>
      <div className="page-header">
        <div>
          <h1>Courses</h1>
          <div className="subtitle">Add courses and tag the ones relevant to your teaching.</div>
        </div>
      </div>

      {error && <div className="error-text">{error}</div>}
      {actionError && <div className="error-text">{actionError}</div>}
      {actionSuccess && <div className="success-text">{actionSuccess}</div>}
      {!coursesData && !error && <Loading />}

      {coursesData && (
        <>
          <section className="panel pad-20">
            <h3 className="section-title compact">Add course</h3>
            <form className="field-grid" onSubmit={addCourse}>
              <div className="field">
                <label htmlFor="newCourseCode">Course ID</label>
                <input id="newCourseCode" value={courseCode} onChange={(event) => setCourseCode(event.target.value.toUpperCase())} placeholder="e.g. UCS503" required />
              </div>
              <div className="field">
                <label htmlFor="newCourseTitle">Course name (optional)</label>
                <input id="newCourseTitle" value={courseTitle} onChange={(event) => setCourseTitle(event.target.value)} placeholder="e.g. Software Engineering" />
              </div>
              <div className="field" style={{ alignSelf: "end" }}>
                <button className="btn btn-primary" type="submit">Add course</button>
              </div>
            </form>
          </section>

          <h3 className="section-title">Courses relevant to you</h3>
          {relevantCourses.length === 0 ? (
            <EmptyState>Tag courses below to add them here.</EmptyState>
          ) : (
            <div className="panel">
              {relevantCourses.map((course) => (
                <div className="panel-row" key={course.id}>
                  <div className="grow">
                    <div className="title">{course.code}</div>
                    <div className="meta">{course.title}</div>
                  </div>
                  <button className="btn btn-outline" type="button" onClick={() => updateTag(course)}>Remove tag</button>
                </div>
              ))}
            </div>
          )}

          <h3 className="section-title section-gap">All courses</h3>
          {courses.length === 0 ? (
            <EmptyState>No courses have been added yet.</EmptyState>
          ) : (
            <div className="panel">
              {courses.map((course) => (
                <div className="panel-row" key={course.id}>
                  <div className="grow">
                    <div className="title">{course.code}</div>
                    <div className="meta">{course.title}</div>
                  </div>
                  <button className="btn btn-outline" type="button" onClick={() => updateTag(course)}>
                    {course.tagged ? "Remove tag" : "Add tag"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </AppShell>
  );
}

export function FacultyExaminations({ user, onLogout }) {
  const { data: exams, error } = useResource(() => api.exams(), []);
  const { data: coursesData } = useResource(() => api.courses(), []);
  const { data: facultyCoursesData } = useResource(() => api.facultyCourses(user.id), [user.id]);
  const courses = coursesData || [];
  const relevantCourseIds = new Set((facultyCoursesData || []).filter((course) => course.tagged).map((course) => course.id));
  const relevantExams = (exams || []).filter((exam) => relevantCourseIds.has(exam.courseId));
  const sessionOptions = academicSessionOptions();
  const currentSession = currentAcademicSession();
  const [courseId, setCourseId] = useState("");
  const [examId, setExamId] = useState("");
  const [examType, setExamType] = useState("MST");
  const [session, setSession] = useState(currentSession);
  const [semester, setSemester] = useState("ODD");
  const [quizNumber, setQuizNumber] = useState("1");
  const [formError, setFormError] = useState("");

  async function addExam(event) {
    event.preventDefault();
    setFormError("");
    try {
      await api.createExam(user.id, { id: examId, courseId, type: examType, session, semester, quizNumber });
      window.location.reload();
    } catch (err) {
      setFormError(err.message);
    }
  }

  async function deleteExam(exam) {
    if (!window.confirm(`Delete ${exam.id}? Its saved sets and format will also be deleted.`)) return;
    try {
      await api.deleteExam(user.id, exam.id);
      window.location.reload();
    } catch (err) {
      setFormError(err.message);
    }
  }

  return (
    <AppShell role="faculty" user={user} onLogout={onLogout}>
      <div className="page-header">
        <div>
          <h1>Examinations</h1>
          <div className="subtitle">Add examinations to the shared course catalogue.</div>
        </div>
      </div>
      {(error || formError) && <div className="error-text">{error || formError}</div>}
      {!exams && !error && <Loading />}
      {exams && (
        <>
          <section className="panel pad-20">
            <h3 className="section-title compact">Add examination</h3>
            <form className="stack" onSubmit={addExam}>
              <div className="field-grid">
                <div className="field">
                  <label htmlFor="examCourseId">Course</label>
                  <select id="examCourseId" value={courseId} onChange={(event) => setCourseId(event.target.value)} required>
                    <option value="">Select a course…</option>
                    {courses.map((course) => <option key={course.id} value={course.id}>{course.code} - {course.title}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="examType">Examination type</label>
                  <select id="examType" value={examType} onChange={(event) => setExamType(event.target.value)}>
                    {EXAM_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="examSession">Session</label>
                  <select id="examSession" value={session} onChange={(event) => setSession(event.target.value)}>
                    {sessionOptions.map((option) => <option key={option} value={option}>{option}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="examSemester">Semester</label>
                  <select id="examSemester" value={semester} onChange={(event) => setSemester(event.target.value)}>
                    {SEMESTERS.map((option) => <option key={option} value={option}>{option}</option>)}
                  </select>
                </div>
              </div>
              {examType === "Quiz" && <div className="field"><label htmlFor="quizNumber">Quiz number</label><input id="quizNumber" type="number" min="1" step="1" required value={quizNumber} onChange={(event) => setQuizNumber(event.target.value)} /></div>}
              <div className="field">
                <label htmlFor="examId">Examination ID (optional)</label>
                <input id="examId" value={examId} onChange={(event) => setExamId(event.target.value.toUpperCase())} placeholder="Generated automatically when empty" />
              </div>
              <button className="btn btn-primary" type="submit" disabled={courses.length === 0}>Add examination</button>
            </form>
          </section>

          <h3 className="section-title">Examinations relevant to you</h3>
          {relevantExams.length === 0 ? <EmptyState>Tag a course on the Courses page to see its examinations here.</EmptyState> : (
            <div className="panel table-panel">
              <div className="table-row table-head exam-table-row">
                <span>Course</span>
                <span>Examination Type</span>
                <span>Session</span>
                <span>Semester</span>
                <span>Examination ID</span>
                <span>Actions</span>
              </div>
              {relevantExams.map((exam) => (
                <div className="table-row exam-table-row" key={exam.id}>
                  <span>{exam.course?.code || exam.courseId}</span>
                  <span>{exam.title}{exam.quizNumber ? ` ${exam.quizNumber}` : ""}</span>
                  <span>{exam.session}</span>
                  <span>{exam.semester || "ODD"}</span>
                  <span>{exam.id}</span>
                  <span className="row-actions">
                    <Link className="btn btn-outline" to={`/faculty/examinations/${exam.id}`}>View</Link>
                    <button className="btn btn-outline" type="button" onClick={() => deleteExam(exam)}>Delete</button>
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </AppShell>
  );
}

function newFormatId(prefix) {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
}

function newQuestion(number) {
  return { id: newFormatId("Q"), number: String(number), type: "text", totalMarks: 1, subparts: [] };
}

function nextQuestionNumber(questions) {
  return questions.reduce((highest, question) => /^\d+$/.test(String(question.number).trim()) ? Math.max(highest, Number(question.number)) : highest, 0) + 1;
}

function BulkQuestionAdder({ onAdd }) {
  const [count, setCount] = useState("1");
  const [type, setType] = useState("mcq_single");
  const [marks, setMarks] = useState("1");
  const [error, setError] = useState("");
  function add(event) {
    event.preventDefault();
    const quantity = Number(count);
    const totalMarks = Number(marks);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 200 || marks === "" || !Number.isFinite(totalMarks) || totalMarks < 0) {
      setError("Enter 1–200 questions and valid non-negative marks.");
      return;
    }
    setError("");
    onAdd(quantity, type, totalMarks);
  }
  return <form className="format-add-question" onSubmit={add}><div className="field-grid"><div className="field"><label>Number of questions</label><input type="number" min="1" max="200" step="1" value={count} onChange={(event) => setCount(event.target.value)} required /></div><div className="field"><label>Question type</label><select value={type} onChange={(event) => setType(event.target.value)}><option value="mcq_single">MCQ — single correct</option><option value="text">Text</option><option value="fill_blank">Fill in the blank</option><option value="true_false">True / False</option><option value="multipart">Multipart</option></select></div><div className="field"><label>Marks per question</label><input type="number" min="0" step="any" value={marks} onChange={(event) => setMarks(event.target.value)} required /></div></div>{error && <div className="error-text">{error}</div>}<button className="btn btn-outline" type="submit">Add questions</button></form>;
}

function subpartMarksTotal(question) {
  return (question.subparts || []).reduce((sum, subpart) => sum + Number(subpart.marks || 0), 0);
}

function questionTypeLabel(type) {
  return {
    text: "Text",
    mcq_single: "MCQ — single correct",
    fill_blank: "Fill in the blank",
    true_false: "True / False",
    multipart: "Multipart",
  }[type] || type;
}

function answerKeyTemplate(entries) {
  return Object.fromEntries(entries.map((entry) => [String(entry.number ?? entry.label), entry.subparts?.length ? answerKeyTemplate(entry.subparts) : entry.type === "true_false" ? false : ""]));
}

function QuizSetAnswerKey({ user, examId, set, onUpdate }) {
  const [text, setText] = useState(() => JSON.stringify(set.answerKey || answerKeyTemplate(set.questions), null, 2));
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(event) {
    event.preventDefault(); setError(""); setMessage(""); setBusy(true);
    try {
      const answerKey = JSON.parse(text);
      await api.saveAnswerKey(user.id, examId, set.id, answerKey);
      onUpdate(answerKey);
      setMessage("Answer key saved.");
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  async function remove() {
    if (!window.confirm("Remove this set's saved answer key?")) return;
    setError(""); setBusy(true);
    try { await api.deleteAnswerKey(user.id, examId, set.id); onUpdate(null); setText(JSON.stringify(answerKeyTemplate(set.questions), null, 2)); setMessage("Answer key removed."); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  const allMcq = set.questions.length > 0 && set.questions.every((question) => question.type === "mcq_single" && !question.subparts?.length);
  return <section className="panel pad-20" style={{ marginTop: 16 }}><h4>Answer key</h4><p className="meta">Based on the saved set format. Use A–D for MCQs, true or false for true/false questions, and strings for text answers. Subparts are nested objects. Save format changes first.</p><form className="stack" onSubmit={save}><label htmlFor={`key-${set.id}`}>Answer key JSON</label><textarea id={`key-${set.id}`} rows={Math.max(5, Math.min(16, set.questions.length + 2))} value={text} onChange={(event) => setText(event.target.value)} /><div className="row-actions"><button className="btn btn-primary" disabled={busy} type="submit">Save answer key</button>{allMcq && <Link className="btn btn-outline" to={`/faculty/examinations/${encodeURIComponent(examId)}/sets/${encodeURIComponent(set.id)}/answer-key`}>Select MCQ answers</Link>}{set.answerKey && <button className="btn btn-outline" type="button" disabled={busy} onClick={remove}>Remove answer key</button>}</div></form>{error && <div className="error-text">{error}</div>}{message && <div className="success-text">{message}</div>}</section>;
}

export function FacultyExaminationDetail({ user, onLogout }) {
  const { examId } = useParams();
  const navigate = useNavigate();
  const { data, error } = useResource(() => api.facultyExam(user.id, examId), [user.id, examId]);
  const { data: coursesData } = useResource(() => api.courses(), []);
  const { data: copyExamsData } = useResource(() => api.exams(), []);
  const { data: ocrTemplates } = useResource(() => api.ocrTemplates(), []);
  const courses = coursesData || [];
  const sessionOptions = academicSessionOptions();
  const [metadata, setMetadata] = useState(null);
  const [format, setFormat] = useState(null);
  const [savedFormat, setSavedFormat] = useState(null);
  const [setName, setSetName] = useState("");
  const [copyCourse, setCopyCourse] = useState("");
  const [copyExam, setCopyExam] = useState("");
  const [copySet, setCopySet] = useState("");
  const [sourceSets, setSourceSets] = useState([]);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [formError, setFormError] = useState("");

  useEffect(() => {
    if (!data) return;
    setMetadata({ courseId: data.courseId, type: data.title, session: data.session, semester: data.semester || "ODD", quizNumber: data.quizNumber || "" });
    setFormat(data.format || { schemaVersion: 1, examId: data.id, sets: [] });
    setSavedFormat(data.format || { schemaVersion: 1, examId: data.id, sets: [] });
  }, [data]);

  useEffect(() => {
    setSourceSets([]);
    setCopySet("");
    if (!copyExam || copyExam === examId) {
      setSourceLoading(false);
      return;
    }
    let active = true;
    setSourceLoading(true);
    api.facultyExam(user.id, copyExam).then((exam) => {
      if (active) setSourceSets(exam.format?.sets || []);
    }).catch((err) => {
      if (active) setFormError(`Could not load source sets: ${err.message}`);
    }).finally(() => {
      if (active) setSourceLoading(false);
    });
    return () => { active = false; };
  }, [copyExam, examId, user.id]);

  async function saveMetadata(event) {
    event.preventDefault();
    setFormError("");
    try {
      await api.updateExam(user.id, examId, metadata);
      setMessage("Examination details saved.");
    } catch (err) {
      setFormError(err.message);
    }
  }

  async function saveFormat() {
    setFormError("");
    const invalidQuestion = format.sets
      .flatMap((set) => set.questions)
      .find((question) => subpartMarksTotal(question) > Number(question.totalMarks));
    if (invalidQuestion) {
      setFormError(`Subpart marks exceed the total for question ${invalidQuestion.number}.`);
      return;
    }
    try {
      const saved = await api.saveExamFormat(user.id, examId, format);
      setFormat(saved);
      setSavedFormat(saved);
      setMessage("Sets and question format saved.");
    } catch (err) {
      setFormError(err.message);
    }
  }

  function updateSet(setId, updater) {
    setFormat((current) => ({ ...current, sets: current.sets.map((set) => set.id === setId ? updater(set) : set) }));
  }

  function addSet(event) {
    event.preventDefault();
    const name = setName.trim();
    if (!name) return;
    const availableSets = copyExam === examId ? format.sets : sourceSets;
    const source = availableSets.find((set) => set.id === copySet);
    if (copyCourse && !source) {
      setFormError("Select a source course, examination, and set to copy.");
      return;
    }
    const questions = (source?.questions || []).map((question) => ({ ...question, id: newFormatId("Q"), subparts: (question.subparts || []).map((subpart) => ({ ...subpart, id: newFormatId("SUB") })) }));
    setFormError("");
    setFormat((current) => ({ ...current, sets: [...current.sets, { id: newFormatId("SET"), name, questions }] }));
    setSetName("");
  }

  if (error) return <AppShell role="faculty" user={user} onLogout={onLogout}><div className="error-text">{error}</div></AppShell>;
  if (!data || !metadata || !format) return <AppShell role="faculty" user={user} onLogout={onLogout}><Loading /></AppShell>;

  return (
    <AppShell role="faculty" user={user} onLogout={onLogout}>
      <div className="page-header">
        <div>
          <h1>{data.id}</h1>
          <div className="subtitle">Configure examination details, sets, and question format.</div>
        </div>
        <button className="btn btn-outline" type="button" onClick={() => navigate("/faculty/examinations")}>Back to examinations</button>
      </div>
      {formError && <div className="error-text">{formError}</div>}
      {message && <div className="success-text">{message}</div>}

      <section className="panel pad-20">
        <h3 className="section-title compact">Examination details</h3>
        <form className="stack" onSubmit={saveMetadata}>
          <div className="field-grid">
            <div className="field"><label htmlFor="detailCourse">Course</label><select id="detailCourse" value={metadata.courseId} onChange={(event) => setMetadata({ ...metadata, courseId: event.target.value })}>{courses.map((course) => <option key={course.id} value={course.id}>{course.code} - {course.title}</option>)}</select></div>
            <div className="field"><label htmlFor="detailType">Examination type</label><select id="detailType" value={metadata.type} onChange={(event) => setMetadata({ ...metadata, type: event.target.value })}>{EXAM_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}</select></div>
            <div className="field"><label htmlFor="detailSession">Session</label><select id="detailSession" value={metadata.session} onChange={(event) => setMetadata({ ...metadata, session: event.target.value })}>{sessionOptions.map((option) => <option key={option} value={option}>{option}</option>)}</select></div>
            <div className="field"><label htmlFor="detailSemester">Semester</label><select id="detailSemester" value={metadata.semester} onChange={(event) => setMetadata({ ...metadata, semester: event.target.value })}>{SEMESTERS.map((option) => <option key={option} value={option}>{option}</option>)}</select></div>
            {metadata.type === "Quiz" && <div className="field"><label htmlFor="detailQuizNumber">Quiz number</label><input id="detailQuizNumber" type="number" min="1" step="1" required value={metadata.quizNumber} onChange={(event) => setMetadata({ ...metadata, quizNumber: event.target.value })} /></div>}
          </div>
          <button className="btn btn-primary" type="submit">Save examination details</button>
        </form>
      </section>

      <section className="panel pad-20" style={{ marginTop: 16 }}>
        <h3 className="section-title compact">Add set</h3>
        <form onSubmit={addSet}>
          <div className="field-grid">
            <div className="field"><label>Set name</label><input value={setName} onChange={(event) => setSetName(event.target.value)} placeholder="e.g. Set A" required /></div>
            <div className="field"><label>Copy from course (optional)</label><select value={copyCourse} onChange={(event) => { setCopyCourse(event.target.value); setCopyExam(""); setCopySet(""); }}><option value="">Start with an empty set</option>{courses.map((course) => <option key={course.id} value={course.id}>{course.code} — {course.name}</option>)}</select></div>
            {copyCourse && <><div className="field"><label>Source examination</label><select value={copyExam} onChange={(event) => { setCopyExam(event.target.value); setCopySet(""); }} required><option value="">Select examination</option>{(copyExamsData || []).filter((exam) => exam.courseId === copyCourse).map((exam) => <option key={exam.id} value={exam.id}>{exam.title} · {exam.session} · {exam.semester} ({exam.id})</option>)}</select></div><div className="field"><label>Source set</label><select value={copySet} onChange={(event) => setCopySet(event.target.value)} disabled={!copyExam || sourceLoading} required><option value="">{sourceLoading ? "Loading sets…" : "Select set"}</option>{(copyExam === examId ? format.sets : sourceSets).map((set) => <option key={set.id} value={set.id}>{set.name}</option>)}</select></div></>}
          </div>
          <div className="row-actions">
          <button className="btn btn-outline" type="submit">Add set</button>
          </div>
        </form>
      </section>

      {format.sets.map((set) => (
        <details className="panel pad-20 format-set" style={{ marginTop: 16 }} key={set.id} open>
          <summary className="format-summary"><span className="format-summary-title">{set.name}</span><span className="format-summary-meta">{set.questions.length} question{set.questions.length === 1 ? "" : "s"} · {set.questions.reduce((total, question) => total + Number(question.totalMarks || 0), 0)} marks</span></summary>
          <div className="format-details-content">
          <div className="page-header">
            <div><h3 className="section-title compact">{set.name}</h3><div className="subtitle">Define questions and optional subparts for this set.</div></div>
            <button className="btn btn-outline" type="button" onClick={() => setFormat({ ...format, sets: format.sets.filter((item) => item.id !== set.id) })}>Delete set</button>
          </div>
          <div className="field-grid">
            <div className="field"><label>Printed OCR set code</label><input value={set.ocrSetCode || ""} placeholder="e.g. A" maxLength={20} onChange={(event) => updateSet(set.id, (current) => ({ ...current, ocrSetCode: event.target.value.toUpperCase() }))} /></div>
            <div className="field"><label>OCR template (server registry)</label><div>{(ocrTemplates || []).find((template) => template.id === set.ocrTemplate)?.label || "Save the set to look up its registered template"}</div></div>
          </div>
          {set.questions.map((question) => {
            const subpartTotal = subpartMarksTotal(question);
            const remainingMarks = Number(question.totalMarks) - subpartTotal;
            return (
            <details className="panel pad-20 format-question" style={{ marginTop: 12 }} key={question.id} open>
              <summary className="format-summary"><span className="format-summary-title">Question {question.number}</span><span className="format-summary-meta">{questionTypeLabel(question.subparts.length > 1 ? "multipart" : question.type)} · {question.totalMarks} marks</span></summary>
              <div className="format-details-content">
              <div className="field-grid">
                <div className="field"><label>Question</label><input value={question.number} onChange={(event) => updateSet(set.id, (current) => ({ ...current, questions: current.questions.map((item) => item.id === question.id ? { ...item, number: event.target.value } : item) }))} /></div>
                <div className="field"><label>Type</label><select value={question.subparts.length > 1 ? "multipart" : question.type} onChange={(event) => updateSet(set.id, (current) => ({ ...current, questions: current.questions.map((item) => item.id === question.id ? { ...item, type: event.target.value } : item) }))}><option value="text">Text</option><option value="mcq_single">MCQ — single correct</option><option value="fill_blank">Fill in the blank</option><option value="true_false">True / False</option><option value="multipart">Multipart</option></select></div>
                <div className="field"><label>Total marks</label><input type="number" min={subpartTotal} step="0.5" value={question.totalMarks} onChange={(event) => updateSet(set.id, (current) => ({ ...current, questions: current.questions.map((item) => item.id === question.id ? { ...item, totalMarks: Math.max(Number(event.target.value), subpartMarksTotal(item)) } : item) }))} /></div>
              </div>
              <div className="row-actions"><button className="btn btn-outline" type="button" onClick={() => updateSet(set.id, (current) => ({ ...current, questions: current.questions.map((item) => item.id === question.id ? { ...item, type: item.subparts.length >= 1 ? "multipart" : item.type, subparts: [...item.subparts, { id: newFormatId("SUB"), label: String.fromCharCode(97 + item.subparts.length), type: "text", marks: 0 }] } : item) }))}>Add subpart</button><button className="btn btn-outline" type="button" onClick={() => updateSet(set.id, (current) => ({ ...current, questions: current.questions.filter((item) => item.id !== question.id) }))}>Delete question</button></div>
              <div className={`format-subparts ${remainingMarks < 0 ? "is-invalid" : ""}`}>
                <div className="format-subparts-header">Subparts <span>{subpartTotal}/{question.totalMarks} marks assigned</span></div>
                {question.subparts.length === 0 ? <div className="muted-text">No subparts added.</div> : question.subparts.map((subpart) => <details className="format-subpart-row" key={subpart.id} open><summary className="format-summary"><span className="format-summary-title">Subpart {subpart.label}</span><span className="format-summary-meta">{questionTypeLabel(subpart.type)} · {subpart.marks} marks</span></summary><div className="field-grid format-details-content"><div className="field"><label>Subpart</label><input value={subpart.label} onChange={(event) => updateSet(set.id, (current) => ({ ...current, questions: current.questions.map((item) => item.id === question.id ? { ...item, subparts: item.subparts.map((part) => part.id === subpart.id ? { ...part, label: event.target.value } : part) } : item) }))} /></div><div className="field"><label>Type</label><select value={subpart.type} onChange={(event) => updateSet(set.id, (current) => ({ ...current, questions: current.questions.map((item) => item.id === question.id ? { ...item, subparts: item.subparts.map((part) => part.id === subpart.id ? { ...part, type: event.target.value } : part) } : item) }))}><option value="text">Text</option><option value="mcq_single">MCQ — single correct</option><option value="fill_blank">Fill in the blank</option><option value="true_false">True / False</option><option value="multipart">Multipart</option></select></div><div className="field"><label>Marks</label><input type="number" min="0" max={Number(subpart.marks) + Math.max(0, remainingMarks)} step="0.5" value={subpart.marks} onChange={(event) => updateSet(set.id, (current) => ({ ...current, questions: current.questions.map((item) => item.id === question.id ? { ...item, subparts: item.subparts.map((part) => part.id === subpart.id ? { ...part, marks: Math.min(Number(event.target.value), Number(part.marks) + Math.max(0, Number(item.totalMarks) - subpartMarksTotal(item))) } : part) } : item) }))} /></div></div></details>)}
              </div>
              </div>
            </details>
            );
          })}
          <BulkQuestionAdder onAdd={(count, type, marks) => updateSet(set.id, (current) => { const start = nextQuestionNumber(current.questions); return { ...current, questions: [...current.questions, ...Array.from({ length: count }, (_, index) => ({ ...newQuestion(start + index), type, totalMarks: marks }))] }; })} />
          {data.title === "Quiz" && (savedFormat?.sets.find((item) => item.id === set.id) ? <QuizSetAnswerKey key={`${set.id}-${JSON.stringify(savedFormat.sets.find((item) => item.id === set.id)?.questions)}`} user={user} examId={examId} set={savedFormat.sets.find((item) => item.id === set.id)} onUpdate={(answerKey) => { setSavedFormat((current) => ({ ...current, sets: current.sets.map((item) => item.id === set.id ? { ...item, answerKey } : item) })); updateSet(set.id, (current) => ({ ...current, answerKey })); }} /> : <p className="meta">Save the set and its format before adding an answer key.</p>)}
          </div>
        </details>
      ))}
      {format.sets.length > 0 && <button className="btn btn-primary" type="button" style={{ marginTop: 16 }} onClick={saveFormat}>Save sets and format</button>}
    </AppShell>
  );
}

export function FacultyQuizAnswerKey({ user, onLogout }) {
  const { examId, setId } = useParams();
  const navigate = useNavigate();
  const { data, error } = useResource(() => api.facultyExam(user.id, examId), [user.id, examId]);
  const [answers, setAnswers] = useState({});
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = data?.format?.sets?.find((item) => item.id === setId);
  useEffect(() => { if (set) setAnswers(set.answerKey || {}); }, [data, setId]);
  async function save(event) {
    event.preventDefault(); setFormError(""); setBusy(true);
    try { await api.saveAnswerKey(user.id, examId, setId, answers); navigate(`/faculty/examinations/${encodeURIComponent(examId)}`); }
    catch (err) { setFormError(err.message); } finally { setBusy(false); }
  }
  if (error) return <AppShell role="faculty" user={user} onLogout={onLogout}><div className="error-text">{error}</div></AppShell>;
  if (!data) return <AppShell role="faculty" user={user} onLogout={onLogout}><Loading /></AppShell>;
  if (data.title !== "Quiz" || !set || !set.questions.length || !set.questions.every((question) => question.type === "mcq_single" && !question.subparts?.length)) return <AppShell role="faculty" user={user} onLogout={onLogout}><p>MCQ entry is available only for saved quiz sets containing exclusively MCQ questions without subparts.</p><Link to={`/faculty/examinations/${encodeURIComponent(examId)}`}>Back to examination</Link></AppShell>;
  return <AppShell role="faculty" user={user} onLogout={onLogout}><div className="page-header"><div><h1>Answer key: {set.name}</h1><p className="subtitle">Select one correct option for each question.</p></div><Link className="btn btn-outline" to={`/faculty/examinations/${encodeURIComponent(examId)}`}>Back to examination</Link></div><form className="panel pad-20 stack" onSubmit={save}>{set.questions.map((question) => <fieldset key={question.id}><legend>Question {question.number}</legend>{["A", "B", "C", "D"].map((option) => <label key={option} style={{ marginRight: 16 }}><input type="radio" name={`answer-${question.id}`} value={option} checked={String(answers[question.number] || "").toUpperCase() === option} onChange={() => setAnswers((current) => ({ ...current, [question.number]: option }))} required /> {option}</label>)}</fieldset>)}{formError && <div className="error-text">{formError}</div>}<button className="btn btn-primary" disabled={busy} type="submit">{busy ? "Saving…" : "Save answer key"}</button></form></AppShell>;
}

export function FacultyQuizReview({ user, onLogout }) {
  const { sheetId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { data, error, setData } = useResource(() => api.quiz(user.id, sheetId), [user.id, sheetId]);
  const { data: sheet, error: sheetError, setData: setSheet } = useResource(() => api.sheet(sheetId, user.id), [user.id, sheetId]);
  const { data: users, error: usersError } = useResource(() => api.users(), []);
  const [answers, setAnswers] = useState({});
  const [studentId, setStudentId] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const reviewIds = location.state?.reviewIds || [sheetId];
  const [batchResults, setBatchResults] = useState(() => location.state?.batchResults);
  const students = (users || []).filter((member) => member.role === "student");

  useEffect(() => { setAnswers({}); setStudentId(""); setFormError(""); }, [sheetId]);

  function returnToPreviousPage(results = batchResults) {
    if (results) navigate("/faculty/upload", { state: { batchResults: results } });
    else navigate("/faculty/sheets");
  }

  function advance(results = batchResults) {
    const remaining = reviewIds.filter((id) => id !== sheetId);
    if (remaining.length) navigate(`/faculty/quiz-review/${remaining[0]}`, { replace: true, state: { reviewIds: remaining, batchResults: results } });
    else returnToPreviousPage(results);
  }

  async function saveReview(event) {
    event.preventDefault();
    setSaving(true);
    setFormError("");
    try {
      const reviewed = await api.reviewQuiz(user.id, sheetId, answers);
      const results = batchResults?.map((item) => item.sheetId === sheetId ? { ...item, result: { ...reviewed, assignedStudentId: item.result?.assignedStudentId } } : item);
      setBatchResults(results);
      setData(reviewed);
      setAnswers({});
      if (sheet?.studentId) advance(results);
    } catch (err) { setFormError(err.message); }
    finally { setSaving(false); }
  }

  async function assignStudent(event) {
    event.preventDefault();
    if (!sheet || !studentId) return;
    setSaving(true);
    setFormError("");
    try {
      const assigned = await api.assignSheet(user.id, { sheetId, studentId, examId: sheet.examId || "", rollNumber: data?.metadata?.roll_number || "", sourceType: sheet.sourceType || "images" });
      const results = batchResults?.map((item) => item.sheetId === sheetId ? { ...item, result: { ...item.result, assignedStudentId: studentId } } : item);
      setBatchResults(results);
      setSheet(assigned);
      if (!data?.questions?.some((question) => question.review_required)) advance(results);
    } catch (err) { setFormError(err.message); }
    finally { setSaving(false); }
  }

  const questions = data?.questions?.filter((question) => question.review_required) || [];
  return <AppShell role="faculty" user={user} onLogout={onLogout}>
    <div className="page-header"><div><h1>Review quiz sheet</h1><div className="subtitle">Sheet {sheetId}{reviewIds.length > 1 ? ` · ${reviewIds.length} sheets remaining` : ""}</div></div><button className="btn btn-outline" type="button" onClick={() => returnToPreviousPage()}>Back</button></div>
    {(error || sheetError || usersError || formError) && <div className="error-text">{error || sheetError || usersError || formError}</div>}
    {(!data || !sheet) && !error && !sheetError && <Loading />}
    {data && sheet && <div className="stack">
      {!sheet.studentId && <section className="panel pad-20"><h3 className="section-title compact">Assign unmatched booklet</h3><p>Detected roll number: {data.metadata?.roll_number || "not recognized"}</p><Link className="btn btn-outline" to={`/faculty/sheets/${sheetId}/view`} target="_blank" rel="noreferrer">Open viewer</Link><form className="stack" onSubmit={assignStudent}><div className="field"><label htmlFor="review-student">Student</label><select id="review-student" value={studentId} onChange={(event) => setStudentId(event.target.value)} required><option value="">Select a student</option>{students.map((student) => <option key={student.id} value={student.id}>{student.id} — {student.name}</option>)}</select></div><button className="btn btn-primary" type="submit" disabled={saving || !studentId}>{saving ? "Saving…" : "Assign student"}</button></form></section>}
      <section className="panel pad-20"><h3 className="section-title compact">Review uncertain answers</h3>{questions.length === 0 ? <><p>No uncertain answers remain for this sheet.</p>{sheet.studentId && <button className="btn btn-outline" type="button" onClick={() => advance()}>Continue</button>}</> : <form className="stack" onSubmit={saveReview}><p>Choose the option written by the student for each flagged answer.</p>{questions.map((question) => <div className="panel-row" key={question.question_number}><strong>Question {question.question_number}</strong>{question.crop_data_url ? <img src={question.crop_data_url} alt={`Answer crop for question ${question.question_number}`} style={{ maxWidth: 180, maxHeight: 100 }} /> : <span>Answer crop unavailable; inspect the PDF.</span>}<span>OCR: {question.raw_ocr_text || "unrecognized"} ({question.confidence == null ? "unknown confidence" : `${Math.round(question.confidence * 100)}%`})</span><fieldset><legend>Student's answer</legend>{["A", "B", "C", "D"].map((option) => <label key={option} style={{ marginRight: 12 }}><input type="radio" name={`review-${sheetId}-${question.question_number}`} value={option} checked={answers[question.question_number] === option} onChange={() => setAnswers((current) => ({ ...current, [question.question_number]: option }))} required /> {option}</label>)}</fieldset></div>)}<button type="submit" className="btn btn-primary" disabled={saving}>{saving ? "Saving…" : "Save answers"}</button></form>}</section>
    </div>}
  </AppShell>;
}

function QuizTemplateMapping({ user, item, templates, onSaved, onCancel }) {
  const [courseCode, setCourseCode] = useState(item.result?.metadata?.course_code || "");
  const [setCode, setSetCode] = useState(item.result?.metadata?.set_code || "");
  const [session, setSession] = useState(item.session);
  const [semester, setSemester] = useState(item.semester);
  const [quizNumber, setQuizNumber] = useState(item.quizNumber || "1");
  const [templateId, setTemplateId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function saveMapping(event) {
    event.preventDefault();
    setError("");
    const normalizedCourse = courseCode.trim().toUpperCase();
    const normalizedSet = setCode.trim().toUpperCase();
    const selectedTemplate = templates.find((template) => template.id === templateId);
    if (!/^[A-Z0-9_-]{2,32}$/.test(normalizedCourse) || !/^[A-Z0-9]{1,20}$/.test(normalizedSet)) {
      setError("Enter a valid course code and a set code containing only letters and digits.");
      return;
    }
    if (!Number.isSafeInteger(Number(quizNumber)) || Number(quizNumber) < 1 || !selectedTemplate) {
      setError("Choose a template and enter a positive quiz number.");
      return;
    }
    const registered = selectedTemplate.mappings?.some((mapping) => mapping.course_code?.toUpperCase() === normalizedCourse && mapping.set_code?.toUpperCase() === normalizedSet && mapping.session === session && mapping.semester === semester && mapping.exam_type?.toLowerCase() === "quiz" && (!mapping.quiz_number || String(mapping.quiz_number) === String(quizNumber)));
    if (!registered) {
      setError("No permanent template mapping matches these details. Check the session and semester, or ask a server maintainer to update the registry.");
      return;
    }
    if (selectedTemplate.pages !== item.pages.length) {
      setError(`This template requires ${selectedTemplate.pages} page(s), but this booklet has ${item.pages.length}.`);
      return;
    }
    setSaving(true);
    try {
      const courses = await api.courses();
      let course = courses.find((entry) => entry.code.toUpperCase() === normalizedCourse);
      if (!course) course = await api.createCourse(user.id, { code: normalizedCourse });
      await api.addCourseTag(user.id, course.id);
      const exams = await api.exams();
      let exam = exams.find((entry) => entry.courseId === course.id && entry.title.toLowerCase() === "quiz" && entry.session === session && entry.semester === semester && Number(entry.quizNumber) === Number(quizNumber));
      if (!exam) exam = await api.createExam(user.id, { courseId: course.id, type: "Quiz", session, semester, quizNumber: Number(quizNumber) });
      const details = await api.facultyExam(user.id, exam.id);
      const format = details.format;
      let target = format.sets.find((set) => (set.ocrSetCode || "").toUpperCase() === normalizedSet);
      if (!target) {
        const matchingNames = format.sets.filter((set) => !set.ocrSetCode && [normalizedSet, `SET ${normalizedSet}`].includes(set.name.trim().toUpperCase()));
        if (matchingNames.length > 1) throw new Error("Several sets have this name. Configure the mapping on the examination page instead.");
        target = matchingNames[0];
      }
      const sets = target ? format.sets.map((set) => set.id === target.id ? { ...set, ocrSetCode: normalizedSet } : set) : [...format.sets, { id: newFormatId("SET"), name: normalizedSet, ocrSetCode: normalizedSet, questions: [] }];
      await api.saveExamFormat(user.id, exam.id, { ...format, sets });
      await onSaved({ examId: exam.id, session, semester, quizNumber: String(quizNumber) });
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  }

  return <section className="panel pad-20"><div className="page-header"><div><h3 className="section-title compact">Map quiz to OCR template</h3><div className="subtitle">Course, examination, and set are created if they do not exist. Existing questions are preserved.</div></div><button className="btn btn-outline" type="button" disabled={saving} onClick={onCancel}>Cancel</button></div>{error && <div className="error-text">{error}</div>}<form className="stack" onSubmit={saveMapping}><div className="field-grid"><div className="field"><label htmlFor="mapping-course">Course code</label><input id="mapping-course" value={courseCode} onChange={(event) => setCourseCode(event.target.value.toUpperCase())} required /></div><div className="field"><label htmlFor="mapping-session">Session</label><select id="mapping-session" value={session} onChange={(event) => setSession(event.target.value)} required>{[...new Set([...academicSessionOptions(), session])].sort().filter(Boolean).map((option) => <option key={option} value={option}>{option}</option>)}</select></div><div className="field"><label htmlFor="mapping-semester">Semester</label><select id="mapping-semester" value={semester} onChange={(event) => setSemester(event.target.value)}>{SEMESTERS.map((option) => <option key={option}>{option}</option>)}</select></div><div className="field"><label htmlFor="mapping-quiz">Quiz number</label><input id="mapping-quiz" type="number" min="1" step="1" value={quizNumber} onChange={(event) => setQuizNumber(event.target.value)} required /></div><div className="field"><label htmlFor="mapping-set">Printed set code</label><input id="mapping-set" value={setCode} onChange={(event) => setSetCode(event.target.value.toUpperCase())} required /></div><div className="field"><label htmlFor="mapping-template">Template</label><select id="mapping-template" value={templateId} onChange={(event) => setTemplateId(event.target.value)} required><option value="">Select a template</option>{templates.map((template) => <option key={template.id} value={template.id}>{template.label || template.id} ({template.pages} pages)</option>)}</select></div></div><p className="meta">Course and set codes must match the text detected on the sheet for automatic matching.</p><button className="btn btn-primary" type="submit" disabled={saving}>{saving ? "Saving mapping and retrying OCR…" : "Save mapping and retry OCR"}</button></form></section>;
}

async function extractBatchQuiz(facultyId, item, template) {
  const form = new FormData();
  form.append("session", item.session);
  form.append("semester", item.semester);
  if (item.quizNumber) form.append("quizNumber", item.quizNumber);
  if (item.expectedCourse) form.append("expectedCourse", item.expectedCourse);
  if (item.expectedTemplate) form.append("expectedTemplate", item.expectedTemplate);
  if (template) form.append("template", template);
  item.pages.forEach((page) => form.append("images", page));
  return api.extractQuiz(facultyId, item.sheetId, form);
}

export function FacultyQuizMapping({ user, onLogout }) {
  const { sheetId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { data: templates, error } = useResource(() => api.ocrTemplates(), []);
  const batchResults = location.state?.batchResults;
  const item = batchResults?.find((entry) => entry.sheetId === sheetId);

  function returnToUpload(results = batchResults) {
    navigate("/faculty/upload", { state: results ? { batchResults: results } : null });
  }

  async function mappingSaved(details) {
    const updatedItem = { ...item, ...details };
    let result;
    try {
      result = await extractBatchQuiz(user.id, updatedItem, "");
    } catch (err) {
      const results = batchResults.map((entry) => entry.sheetId === sheetId ? { ...updatedItem, error: err.message } : entry);
      returnToUpload(results);
      return;
    }
    const results = batchResults.map((entry) => entry.sheetId === sheetId ? { ...updatedItem, examId: result.exam_id || updatedItem.examId || null, result, error: "" } : entry);
    if (result.status === "extracted" && (!result.assignedStudentId || result.questions?.some((question) => question.review_required))) {
      navigate(`/faculty/quiz-review/${sheetId}`, { state: { reviewIds: [sheetId], batchResults: results } });
    } else {
      returnToUpload(results);
    }
  }

  return <AppShell role="faculty" user={user} onLogout={onLogout}>
    <div className="page-header"><div><h1>Map quiz to OCR template</h1><div className="subtitle">Sheet {sheetId}</div></div></div>
    {item?.result?.error && <div className="hint-box"><p>{item.result.error}</p><p>Detected course: {item.result.metadata?.course_code || "unknown"}; set: {item.result.metadata?.set_code || "unknown"}. Uploaded with session {item.session}, semester {item.semester}{item.quizNumber ? `, quiz ${item.quizNumber}` : ""}. Check these details before saving.</p><p>The set must also have a saved question format before answers can be extracted.</p></div>}
    {error && <div className="error-text">{error}</div>}
    {!item ? <div className="panel pad-20"><p>Upload context is unavailable. Return to the upload page and select the booklet again.</p><Link className="btn btn-outline" to="/faculty/upload">Back to upload</Link></div> : !templates && !error ? <Loading /> : templates && <QuizTemplateMapping user={user} item={item} templates={templates} onSaved={mappingSaved} onCancel={() => returnToUpload()} />}
  </AppShell>;
}

export function FacultyUpload({ user, onLogout }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { data: exams } = useResource(() => api.exams(), []);
  const { data: ocrTemplates } = useResource(() => api.ocrTemplates(), []);
  const { data: coursesData } = useResource(() => api.courses(), []);
  const courses = coursesData || [];
  const { data: users } = useResource(() => api.users(), []);
  const students = useMemo(() => (users || []).filter((member) => member.role === "student"), [users]);

  const [mode, setMode] = useState(() => location.state?.batchResults?.length ? "images" : "video");
  const [videoFile, setVideoFile] = useState(null);
  const [imageFiles, setImageFiles] = useState([]);
  const [pagesPerBooklet, setPagesPerBooklet] = useState("");
  const [batchResults, setBatchResults] = useState(() => location.state?.batchResults || []);
  const [batchTemplate, setBatchTemplate] = useState("");
  const [modifyPdfFile, setModifyPdfFile] = useState(null);
  const [modifyImageFile, setModifyImageFile] = useState(null);
  const [sourcePdfName, setSourcePdfName] = useState("");
  const [operation, setOperation] = useState("delete_page");
  const [pageNumber, setPageNumber] = useState("1");
  const [outputName, setOutputName] = useState("");
  const [courseId, setCourseId] = useState("");
  const [examId, setExamId] = useState("");
  const [uploadSession, setUploadSession] = useState(currentAcademicSession());
  const [uploadSemester, setUploadSemester] = useState(() => { const month = new Date().getMonth(); return month >= 6 ? "ODD" : month < 4 ? "EVEN" : "SUMMER"; });
  const [uploadQuizNumber, setUploadQuizNumber] = useState("");
  const [studentId, setStudentId] = useState("");
  const [rollNumber, setRollNumber] = useState("");
  const [name, setName] = useState("");
  const [processResult, setProcessResult] = useState(null);
  const [quizResult, setQuizResult] = useState(null);
  const [manualTemplate, setManualTemplate] = useState("");
  const [busy, setBusy] = useState(false);
  const [processing, setProcessing] = useState(null);
  const [assigning, setAssigning] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  useEffect(() => {
    if (!studentId && students.length > 0) {
      setStudentId(students[0].id);
    }
  }, [students, studentId]);

  async function handleProcess(event) {
    event.preventDefault();
    setError("");
    setSuccess("");
    setBusy(true);
    setProcessing({ message: "Preparing upload…" });
    try {
      setQuizResult(null);
      setManualTemplate("");
      if (mode === "images") {
        if (!imageFiles.length) throw new Error("Choose images first.");
        if (![1, 2].includes(pagesPerBooklet)) throw new Error("Choose whether each booklet has one page or two pages.");
        if (pagesPerBooklet === 2 && imageFiles.length !== 2) throw new Error("Two-page templates require exactly two images: one front and one back.");
        if (imageFiles.length % pagesPerBooklet !== 0) throw new Error("The image count must be a multiple of the pages per booklet.");
        const results = [];
        setBatchResults([]);
        setProcessResult(null);
        const total = imageFiles.length / pagesPerBooklet;
        let batchCourse = "";
        let batchTemplateId = "";
        for (let index = 0; index < imageFiles.length; index += pagesPerBooklet) {
          const pages = imageFiles.slice(index, index + pagesPerBooklet);
          const item = { pages, session: uploadSession, semester: uploadSemester, quizNumber: uploadQuizNumber, expectedCourse: batchCourse, expectedTemplate: batchTemplateId, sheetId: null, result: null, error: "" };
          const completed = index / pagesPerBooklet;
          try {
            setProcessing({ message: `Processing ${pagesPerBooklet === 1 ? "image" : "booklet"} ${completed + 1}/${total}: uploading and creating PDF…`, completed, total });
            const form = new FormData();
            pages.forEach((page) => form.append("images", page));
            const pdf = await api.processImages(user.id, form);
            item.sheetId = pdf.sheetId;
            item.pdfUrl = pdf.pdfUrl;
            item.pdfName = pdf.pdf_name;
            setProcessing({ message: `Processing ${pagesPerBooklet === 1 ? "image" : "booklet"} ${completed + 1}/${total}: extracting quiz answers…`, completed, total });
            item.result = await extractBatchQuiz(user.id, item, "");
            item.examId = item.result.exam_id || null;
            if (item.result.status === "extracted" && !batchCourse) {
              batchCourse = item.result.metadata?.course_code || "";
              batchTemplateId = item.result.template;
            }
          } catch (err) { item.error = err.message; }
          results.push(item);
          setBatchResults([...results]);
          setProcessing({ message: `Processed ${completed + 1}/${total} booklet(s).`, completed: completed + 1, total });
          if (item.error || item.result?.status !== "extracted") {
            setError(`Batch stopped at booklet ${completed + 1}; ${total - completed - 1} remaining booklet(s) were not processed.`);
            break;
          }
        }
        if (results.every((item) => !item.error && item.result?.status === "extracted")) setSuccess(`Processed ${results.length} booklet(s). Resolve any assignment issues below.`);
        const reviewIds = results.filter((item) => item.result?.status === "extracted" && (!item.result.assignedStudentId || item.result.questions?.some((question) => question.review_required))).map((item) => item.sheetId);
        if (reviewIds.length) navigate(`/faculty/quiz-review/${reviewIds[0]}`, { state: { reviewIds, batchResults: results } });
        else if (results.at(-1)?.result?.status === "template_required") navigate(`/faculty/quiz-mapping/${results.at(-1).sheetId}`, { state: { batchResults: results } });
        return;
      }
      const formData = new FormData();
      if (outputName) formData.append("output_name", outputName);

      if (mode === "video") {
        if (!videoFile) throw new Error("Choose a video file first.");
        formData.append("video", videoFile);
        setProcessing({ message: "Uploading video and extracting pages…" });
        const result = await api.processVideo(user.id, formData);
        setProcessResult(result);
        setSuccess(`Generated ${result.pdf_name}.`);
      } else {
        setProcessing({ message: "Uploading files and modifying PDF…" });
        formData.append("operation", operation);
        if (sourcePdfName) formData.append("source_pdf_name", sourcePdfName);
        if (pageNumber) formData.append("page_number", pageNumber);
        if (modifyPdfFile) formData.append("pdf", modifyPdfFile);
        if (modifyImageFile) formData.append("image", modifyImageFile);
        const result = await api.modifyPdf(user.id, formData);
        setProcessResult(result);
        setSuccess(`Created ${result.output_pdf}.`);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setProcessing(null);
      setBusy(false);
    }
  }

  async function retryBatchQuiz(index, replacement = null, template = batchTemplate) {
    const item = replacement || batchResults[index];
    if (!item?.sheetId) return;
    setBusy(true);
    setProcessing({ message: `Retrying OCR for booklet ${index + 1}…` });
    try {
      const result = await extractBatchQuiz(user.id, item, template);
      const updated = batchResults.map((entry, entryIndex) => entryIndex === index ? { ...item, examId: result.exam_id || item.examId || null, result, error: "" } : entry);
      setBatchResults(updated);
      setBatchTemplate("");
      if (result.status === "extracted" && (!result.assignedStudentId || result.questions?.some((question) => question.review_required))) navigate(`/faculty/quiz-review/${item.sheetId}`, { state: { reviewIds: [item.sheetId], batchResults: updated } });
    } catch (err) {
      setBatchResults((current) => current.map((entry, entryIndex) => entryIndex === index ? { ...item, error: err.message } : entry));
    } finally { setProcessing(null); setBusy(false); }
  }

  async function extractQuiz(sheetId, template) {
    const form = new FormData();
    form.append("examId", examId);
    if (template) form.append("template", template);
    if (mode === "video") form.append("video", videoFile);
    else imageFiles.forEach((file) => form.append("images", file));
    const result = await api.extractQuiz(user.id, sheetId, form);
    setQuizResult(result);
    if (result.status === "extracted") setSuccess(`Quiz extracted.${result.assignedStudentId ? ` Assigned to ${result.assignedStudentId}.` : " Student could not be confidently matched; assign manually."} Review uncertain answers on the sheets page.`);
  }

  async function retryQuiz() {
    setBusy(true);
    setError("");
    setProcessing({ message: "Retrying quiz OCR…" });
    try { await extractQuiz(processResult.sheetId, manualTemplate); }
    catch (err) { setError(err.message); }
    finally { setProcessing(null); setBusy(false); }
  }

  async function handleAssign(event) {
    event.preventDefault();
    if (!processResult) return;
    setError("");
    setSuccess("");
    setAssigning(true);
    try {
      const pdfName = processResult.pdf_name || processResult.output_pdf;
      const pdfUrl = processResult.pdfUrl || `/files/generated/pdfs/${pdfName}`;
      const created = await api.assignSheet(user.id, {
        sheetId: processResult.sheetId,
        fileName: pdfName,
        pdfName,
        pdfUrl,
        examId: examId || "",
        studentId,
        rollNumber,
        name,
        sourceType: mode,
        pagesExtracted: processResult.pages_extracted || processResult.image_count || 0,
      });
      setSuccess(`Assigned ${created.id} to ${created.studentName}.`);
      setProcessResult(null);
      setExamId("");
      setRollNumber("");
      setName("");
    } catch (err) {
      setError(err.message);
    } finally {
      setAssigning(false);
    }
  }

  const processedPdfName = processResult?.pdf_name || processResult?.output_pdf;
  const processedPdfUrl = processResult?.pdfUrl || (processedPdfName ? `/files/generated/pdfs/${processedPdfName}` : "");
  const courseExams = courseId ? (exams || []).filter((exam) => exam.courseId === courseId && exam.session === uploadSession && exam.semester === uploadSemester) : [];
  const videoExams = courseExams.filter((exam) => exam.title?.toLowerCase() !== "quiz");

  return (
    <AppShell role="faculty" user={user} onLogout={onLogout}>
      <div className="page-header">
        <div>
          <h1>Upload / Process</h1>
          <div className="subtitle">Upload quiz images for OCR, or videos for longer examination booklets.</div>
        </div>
      </div>

      {error && <div className="error-text">{error}</div>}
      {success && <div className="success-banner">{success}</div>}
      {processing && <div className="processing-status" role="status" aria-live="polite"><span className="processing-spinner" aria-hidden="true" /><div className="processing-details"><strong>{processing.message}</strong>{processing.total ? <><progress value={processing.completed} max={processing.total} aria-label="Booklets processed" /><span>{processing.completed} of {processing.total} booklet(s) processed</span></> : <progress aria-label="Processing in progress" />}</div></div>}

      {!exams && <Loading />}

      {exams && (
        <div className="two-col upload-layout">
          <section className="panel pad-20">
            <div className="segmented">
              <button className={`segment ${mode === "video" ? "active" : ""}`} onClick={() => { setMode("video"); setExamId(""); }} type="button" disabled={busy}>
                Exam video
              </button>
              <button className={`segment ${mode === "images" ? "active" : ""}`} onClick={() => { setMode("images"); setExamId(""); }} type="button" disabled={busy}>
                Quiz images
              </button>
              <button className={`segment ${mode === "modify" ? "active" : ""}`} onClick={() => setMode("modify")} type="button" disabled={busy}>
                Modify PDF
              </button>
            </div>

            <form onSubmit={handleProcess} className="stack">
              <fieldset className="processing-form-fields stack" disabled={busy}>
              {mode !== "modify" && <div className="field-grid">{mode === "video" && <div className="field"><label>Course</label><select value={courseId} onChange={(event) => { setCourseId(event.target.value); setExamId(""); }}><option value="">Select course</option>{courses.map((course) => <option key={course.id} value={course.id}>{course.code} — {course.title}</option>)}</select></div>}<div className="field"><label>Session</label><select value={uploadSession} onChange={(event) => { setUploadSession(event.target.value); setExamId(""); }}>{academicSessionOptions().map((session) => <option key={session}>{session}</option>)}</select></div><div className="field"><label>Semester</label><select value={uploadSemester} onChange={(event) => { setUploadSemester(event.target.value); setExamId(""); }}>{SEMESTERS.map((semester) => <option key={semester}>{semester}</option>)}</select></div>{mode === "video" ? <div className="field"><label>Examination</label><select value={examId} onChange={(event) => setExamId(event.target.value)} disabled={!courseId}><option value="">Select examination</option>{videoExams.map((exam) => <option key={exam.id} value={exam.id}>{exam.title} ({exam.id})</option>)}</select></div> : <div className="field"><label>Quiz number (optional)</label><input type="number" min="1" step="1" value={uploadQuizNumber} onChange={(event) => setUploadQuizNumber(event.target.value)} placeholder="Required if mappings are ambiguous" /></div>}</div>}
              {mode === "video" && (
                <div className="field">
                  <label htmlFor="video-file">Video file</label>
                  <div className="muted-text">For longer answer booklets, such as MST or EST. Quiz OCR uses images instead.</div>
                  <input id="video-file" type="file" accept="video/*" onChange={(event) => setVideoFile(event.target.files?.[0] || null)} />
                </div>
              )}

              {mode === "images" && (
                <div className="field">
                  <label htmlFor="image-files">Image files</label>
                  <div className="muted-text">Images are for quiz OCR. One-page templates support batches; for two-page templates, select exactly one front and one back image, in that order.</div>
                  <input
                    id="image-files"
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={(event) => setImageFiles(Array.from(event.target.files || []))}
                  />
                  <div className="field"><label htmlFor="pages-per-booklet">Pages per booklet</label><select id="pages-per-booklet" value={pagesPerBooklet} onChange={(event) => setPagesPerBooklet(event.target.value ? Number(event.target.value) : "")} required><option value="">Select pages per booklet…</option><option value={1}>1 page per student (batch)</option><option value={2}>2 pages for one student (front, then back)</option></select></div>
                  {imageFiles.length > 0 && pagesPerBooklet === 1 && <div className="hint-box">{imageFiles.length} image(s) will be processed as {imageFiles.length} separate one-page booklet(s). For a front and back, choose 2 pages per booklet instead.</div>}
                  {imageFiles.length > 0 && pagesPerBooklet === 2 && <div className="hint-box">The two selected images will be processed together as one booklet, in the order selected: front, then back. Selected: {imageFiles.map((file) => file.name).join(", ")}.</div>}
                </div>
              )}

              {mode === "modify" && (
                <>
                  <div className="field-grid">
                    <div className="field">
                      <label htmlFor="operation">Operation</label>
                      <select id="operation" value={operation} onChange={(event) => setOperation(event.target.value)}>
                        <option value="delete_page">Delete page</option>
                        <option value="add_page">Add page</option>
                        <option value="replace_page">Replace page</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="pageNumber">Page number</label>
                      <input id="pageNumber" type="number" min="1" value={pageNumber} onChange={(event) => setPageNumber(event.target.value)} />
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor="sourcePdfName">Existing PDF name</label>
                    <input
                      id="sourcePdfName"
                      placeholder="answer_sheet_1.pdf"
                      value={sourcePdfName}
                      onChange={(event) => setSourcePdfName(event.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="modifyPdfFile">Upload source PDF instead</label>
                    <input id="modifyPdfFile" type="file" accept="application/pdf" onChange={(event) => setModifyPdfFile(event.target.files?.[0] || null)} />
                  </div>
                  <div className="field">
                    <label htmlFor="modifyImageFile">Replacement / inserted image</label>
                    <input id="modifyImageFile" type="file" accept="image/*" onChange={(event) => setModifyImageFile(event.target.files?.[0] || null)} />
                  </div>
                </>
              )}

              {mode !== "images" && <div className="field">
                <label htmlFor="outputName">Output PDF name</label>
                <input id="outputName" placeholder="answer_sheet_1.pdf" value={outputName} onChange={(event) => setOutputName(event.target.value)} />
              </div>}

              <button className="btn btn-primary" type="submit" disabled={busy}>
                {busy ? "Processing…" : "Run CV pipeline"}
              </button>
              </fieldset>
            </form>
          </section>

          <section className="stack">
            {batchResults.length > 0 && <div className="panel pad-20"><h3 className="section-title compact">Quiz batch</h3>{batchResults.map((item, index) => <div className="panel-row" key={index}><div className="grow"><strong>Booklet {index + 1}</strong><div className="meta">{item.pages.map((page) => page.name).join(", ")}</div><div>{item.error || (item.result?.status !== "extracted" ? item.result?.error || "Processing required" : item.result?.assignedStudentId ? `Assigned to ${item.result.assignedStudentId}` : "Needs student assignment")}</div>{["template_required", "format_required"].includes(item.result?.status) && <div className="meta">Detected course: {item.result.metadata?.course_code || "unknown"}; set: {item.result.metadata?.set_code || "unknown"}.</div>}</div>{(["template_required", "format_required"].includes(item.result?.status) && !item.examId) && <button type="button" className="btn btn-outline" disabled={busy} onClick={() => navigate(`/faculty/quiz-mapping/${item.sheetId}`, { state: { batchResults } })}>Configure examination</button>}{item.result?.status === "format_required" && item.examId && <Link className="btn btn-outline" to={`/faculty/examinations/${encodeURIComponent(item.examId)}`} target="_blank" rel="noreferrer">Add question format</Link>}{item.result?.status === "extracted" && (!item.result.assignedStudentId || item.result.questions?.some((question) => question.review_required)) && <button type="button" className="btn btn-outline" onClick={() => navigate(`/faculty/quiz-review/${item.sheetId}`, { state: { reviewIds: [item.sheetId], batchResults } })}>Review / assign</button>}{item.sheetId && <Link className="btn btn-outline" to={`/faculty/sheets/${item.sheetId}/view`} target="_blank" rel="noreferrer">Open viewer</Link>}{item.sheetId && (item.error || ["template_required", "format_required"].includes(item.result?.status)) && <button className="btn btn-outline" disabled={busy} onClick={() => retryBatchQuiz(index, null, "")}>Retry OCR</button>}</div>)}<p className="meta">Review uncertain answers on the faculty sheets page.</p></div>}
            <div className="panel pad-20">
              <h3 className="section-title compact">Result</h3>
              {!processResult ? (
                <EmptyState>No output yet.</EmptyState>
              ) : (
                <div className="stack">
                  {["template_required", "format_required"].includes(quizResult?.status) && <div className="hint-box"><p>{quizResult.error}</p><p>Detected course: {quizResult.metadata?.course_code || "unknown"}; set: {quizResult.metadata?.set_code || "unknown"}.</p><Link className="btn btn-outline" to={quizResult.exam_id ? `/faculty/examinations/${encodeURIComponent(quizResult.exam_id)}` : "/faculty/examinations"} target="_blank" rel="noreferrer">{quizResult.exam_id ? "Add question format" : "Configure examination"}</Link><select value={manualTemplate} onChange={(event) => setManualTemplate(event.target.value)}><option value="">Select a template</option>{(ocrTemplates || []).map((template) => <option key={template.id} value={template.id}>{template.label || template.id} ({template.pages} pages)</option>)}</select><button type="button" className="btn btn-outline" disabled={!manualTemplate || busy} onClick={retryQuiz}>Extract with selected template</button><button type="button" className="btn btn-outline" disabled={busy} onClick={() => { setManualTemplate(""); setError(""); setBusy(true); setProcessing({ message: "Retrying template mapping and OCR…" }); extractQuiz(processResult.sheetId, "").catch((err) => setError(err.message)).finally(() => { setProcessing(null); setBusy(false); }); }}>Retry mapping</button></div>}
                  {error && !quizResult && (exams || []).find((exam) => exam.id === examId)?.title?.toLowerCase() === "quiz" && <button type="button" className="btn btn-outline" disabled={busy} onClick={retryQuiz}>Retry quiz OCR</button>}
                  <div className="result-box">
                    <div className="title">{processedPdfName}</div>
                    <div className="meta">{processedPdfUrl}</div>
                  </div>
                  {"pages_extracted" in processResult && (
                    <div className="meta">Pages extracted: {processResult.pages_extracted}</div>
                  )}
                  {"image_count" in processResult && (
                    <div className="meta">Images stitched: {processResult.image_count}</div>
                  )}
                  {"original_page_count" in processResult && (
                    <div className="meta">
                      Pages: {processResult.original_page_count} → {processResult.updated_page_count}
                    </div>
                  )}
                  {processResult.sheetId ? (
                    <Link className="btn btn-outline" to={`/faculty/sheets/${processResult.sheetId}/view`} target="_blank" rel="noreferrer">
                      Open viewer
                    </Link>
                  ) : processedPdfUrl && (
                    <a className="btn btn-outline" href={processedPdfUrl} target="_blank" rel="noreferrer">
                      Open generated PDF
                    </a>
                  )}
                </div>
              )}
            </div>

            {mode !== "modify" && processResult && !quizResult?.assignedStudentId && (
              <div className="panel pad-20">
                <h3 className="section-title compact">Assign generated sheet</h3>
                <form onSubmit={handleAssign} className="stack">
                  {courses.length > 0 ? (
                    <div className="field-grid">
                      <div className="field">
                        <label htmlFor="courseId">Course</label>
                        <select
                          id="courseId"
                          value={courseId}
                          onChange={(event) => {
                            setCourseId(event.target.value);
                            setExamId("");
                          }}
                        >
                          <option value="">Select a course…</option>
                          {courses.map((course) => (
                            <option key={course.id} value={course.id}>
                              {course.code} - {course.title}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor="examId">Examination</label>
                        <select
                          id="examId"
                          value={examId}
                          disabled={!courseId}
                          onChange={(event) => setExamId(event.target.value)}
                        >
                          <option value="">Select an examination…</option>
                          {videoExams.map((exam) => (
                            <option key={exam.id} value={exam.id}>
                              {exam.title} ({exam.session})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ) : (
                    <div className="hint-box">No courses or examinations are configured yet. This sheet will be saved without one.</div>
                  )}
                  <div className="field">
                    <label htmlFor="studentId">Student</label>
                    {students.length > 0 ? (
                      <select id="studentId" value={studentId} onChange={(event) => setStudentId(event.target.value)}>
                        <option value="">Select a student…</option>
                        {students.map((student) => (
                          <option key={student.id} value={student.id}>
                            {student.id} - {student.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input value="No student accounts yet" disabled />
                    )}
                  </div>
                  <div className="field-grid">
                    <div className="field">
                      <label htmlFor="rollNumber">Roll number</label>
                      <input id="rollNumber" value={rollNumber} onChange={(event) => setRollNumber(event.target.value
                      )} />
                    </div>
                    <div className="field">
                      <label htmlFor="name">Student name</label>
                      <input id="name" value={name} onChange={(event) => setName(event.target.value
                      )} />
                    </div>
                  </div>
                  <button className="btn btn-primary" type="submit" disabled={assigning}>
                    {assigning ? "Assigning…" : "Assign to student"}
                  </button>
                </form>
              </div>
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}

export function FacultyComplaints({ user, onLogout }) {
  const { data, error } = useResource(() => api.facultyComplaints(user.id), [user.id]);
  const pendingCount = data ? data.filter((item) => item.status === "Pending" || item.status === "Under Review").length : 0;
  const resolvedCount = data ? data.filter((item) => item.status === "Resolved").length : 0;
  const [activeComplaint, setActiveComplaint] = useState(null);
  const [resolveComment, setResolveComment] = useState("");
  const [resolveModalOpen, setResolveModalOpen] = useState(false);
  const [viewFilter, setViewFilter] = useState("pending");

  async function changeStatus(id, status) {
    try {
      await api.updateComplaintStatus(user.id, id, status);
      window.location.reload();
    } catch (err) {
      alert(err.message);
    }
  }

  return (
    <AppShell role="faculty" user={user} onLogout={onLogout}>
      <div className="page-header">
        <div>
          <h1>Student Complaints</h1>
          <div className="subtitle">Track and triage requests raised against answer sheets.</div>
        </div>
      </div>

      {data && (
        <div className="stat-grid" style={{ marginBottom: 18 }}>
          <StatCard label="Pending complaints" value={pendingCount} tone="warn" />
          <StatCard label="Resolved complaints" value={resolvedCount} tone="success" />
        </div>
      )}

      <div className="segmented" style={{ marginBottom: 18 }}>
        <button className={`segment ${viewFilter === "pending" ? "active" : ""}`} type="button" onClick={() => setViewFilter("pending")}>
          Pending
        </button>
        <button className={`segment ${viewFilter === "resolved" ? "active" : ""}`} type="button" onClick={() => setViewFilter("resolved")}>
          Resolved
        </button>
      </div>

      {error && <div className="error-text">{error}</div>}
      {!data && !error && <Loading />}
      {data && data.length === 0 && <EmptyState>No complaints yet.</EmptyState>}
      {data && data.filter((item) => (viewFilter === "pending" ? item.status !== "Resolved" : item.status === "Resolved")).length === 0 && (
        <EmptyState>No complaints in this view.</EmptyState>
      )}
      {data && data.length > 0 && (
        <div className="panel">
          {data
            .filter((item) => (viewFilter === "pending" ? item.status !== "Resolved" : item.status === "Resolved"))
            .map((item) => (
            <div className="panel-row" key={item.id}>
              <div className="grow">
                <div className="title">
                  {item.title} · {item.studentName || "Unknown student"}
                </div>
                <div className="meta">
                  {item.course?.code} · {item.studentEmail || "-"} · {item.createdAt}
                </div>
                <div className="message-box">{item.description}</div>
              </div>
              <StatusPill status={item.status || "Pending"} />
              <div className="row-actions">
                {item.latestPdfUrl && (
                  <Link className="btn btn-outline" to={`/faculty/sheets/${item.sheetId}/view?complaintId=${item.id}`}>
                    Review PDF
                  </Link>
                )}
                {item.status !== "Under Review" && (
                  <button className="btn btn-outline" onClick={() => changeStatus(item.id, "Under Review")}>
                    Under review
                  </button>
                )}
                {item.status !== "Resolved" && (
                  <button
                    className="btn btn-primary"
                    onClick={() => {
                      setActiveComplaint(item);
                      setResolveComment("");
                      setResolveModalOpen(true);
                    }}
                  >
                    Resolve
                  </button>
                )}
                {item.status !== "Resolved" && (
                  <button className="btn btn-outline" onClick={() => changeStatus(item.id, "Resolved")}>
                    Resolve without comment
                  </button>
                )}
                {item.status !== "Rejected" && (
                  <button className="btn btn-outline" onClick={() => changeStatus(item.id, "Rejected")}>
                    Reject
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {resolveModalOpen && activeComplaint && (
        <div className="modal-backdrop" onClick={() => setResolveModalOpen(false)}>
          <div className="modal-card" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <h3>Resolve complaint</h3>
              <button className="icon-button" type="button" onClick={() => setResolveModalOpen(false)}>
                ×
              </button>
            </div>
            <div className="message-box" style={{ marginBottom: 12 }}>
              {activeComplaint.title}
            </div>
            <div className="field">
              <label htmlFor="resolveComment">Comment</label>
              <textarea
                id="resolveComment"
                rows="4"
                value={resolveComment}
                onChange={(event) => setResolveComment(event.target.value)}
                placeholder="Add a resolution note for the student"
              />
            </div>
            <div className="row-actions">
              <button
                className="btn btn-primary"
                type="button"
                onClick={async () => {
                  await api.updateComplaintStatus(user.id, activeComplaint.id, "Resolved", resolveComment);
                  setResolveModalOpen(false);
                  window.location.reload();
                }}
              >
                Resolve with comment
              </button>
              <button
                className="btn btn-outline"
                type="button"
                onClick={async () => {
                  await api.updateComplaintStatus(user.id, activeComplaint.id, "Resolved");
                  setResolveModalOpen(false);
                  window.location.reload();
                }}
              >
                Resolve without comment
              </button>
              <button className="btn btn-outline" type="button" onClick={() => setResolveModalOpen(false)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}

export function FacultyHistory({ user, onLogout }) {
  const { data, error } = useResource(() => api.facultyHistory(user.id), [user.id]);

  return (
    <AppShell role="faculty" user={user} onLogout={onLogout}>
      <div className="page-header">
        <div>
          <h1>Review History</h1>
          <div className="subtitle">Closed requests and resolved review notes.</div>
        </div>
      </div>

      {error && <div className="error-text">{error}</div>}
      {!data && !error && <Loading />}
      {data && data.length === 0 && <EmptyState>No resolved requests yet.</EmptyState>}
      {data && data.length > 0 && (
        <div className="panel">
          {data.map((item) => (
            <div className="panel-row" key={item.id}>
              <div className="grow">
                <div className="title">{item.studentName} · {item.question}</div>
                <div className="meta">
                  {item.course?.code} · {item.createdAt}
                </div>
              </div>
              <StatusPill status={item.status} />
            </div>
          ))}
        </div>
      )}
    </AppShell>
  );
}
