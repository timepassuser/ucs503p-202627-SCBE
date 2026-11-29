const BASE = "/api";

async function request(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
  if (options.body && !isFormData && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  if (options.method && options.method !== "GET") headers["X-SCBE-Request"] = "1";

  const response = await fetch(`${BASE}${path}`, {
    ...options,
    headers,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Request failed");
  }
  return data;
}

async function upload(path, formData) {
  const response = await fetch(`${BASE}${path}`, {
    method: "POST",
    body: formData,
    headers: { "X-SCBE-Request": "1" },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Upload failed");
  }
  return data;
}

export const api = {
  health: () => request("/health"),
  login: (payload) => request("/auth/login", { method: "POST", body: JSON.stringify(payload) }),
  session: () => request("/auth/session"),
  logout: () => request("/auth/logout", { method: "POST" }),
  register: (payload) => request("/auth/register", { method: "POST", body: JSON.stringify(payload) }),
  users: () => request("/users"),
  courses: () => request("/courses"),
  facultyCourses: (facultyId) => request(`/faculty/${facultyId}/courses`),
  exams: () => request("/exams"),
  ocrTemplates: () => request("/ocr-templates"),
  createCourse: (facultyId, payload) =>
    request(`/faculty/${facultyId}/courses`, { method: "POST", body: JSON.stringify(payload) }),
  createExam: (facultyId, payload) =>
    request(`/faculty/${facultyId}/exams`, { method: "POST", body: JSON.stringify(payload) }),
  facultyExam: (facultyId, examId) => request(`/faculty/${facultyId}/exams/${examId}`),
  updateExam: (facultyId, examId, payload) =>
    request(`/faculty/${facultyId}/exams/${examId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  saveExamFormat: (facultyId, examId, format) =>
    request(`/faculty/${facultyId}/exams/${examId}/format`, { method: "PUT", body: JSON.stringify(format) }),
  saveAnswerKey: (facultyId, examId, setId, answerKey) =>
    request(`/faculty/${facultyId}/exams/${examId}/sets/${setId}/answer-key`, { method: "PUT", body: JSON.stringify({ answerKey }) }),
  deleteAnswerKey: (facultyId, examId, setId) =>
    request(`/faculty/${facultyId}/exams/${examId}/sets/${setId}/answer-key`, { method: "DELETE" }),
  deleteExam: (facultyId, examId) =>
    request(`/faculty/${facultyId}/exams/${examId}`, { method: "DELETE" }),
  addCourseTag: (facultyId, courseId) =>
    request(`/faculty/${facultyId}/courses/${courseId}/tag`, { method: "POST" }),
  removeCourseTag: (facultyId, courseId) =>
    request(`/faculty/${facultyId}/courses/${courseId}/tag`, { method: "DELETE" }),
  studentDashboard: (id) => request(`/students/${id}/dashboard`),
  studentSheets: (id) => request(`/students/${id}/sheets`),
  studentRequests: (id) => request(`/students/${id}/requests`),
  studentComplaints: (id) => request(`/students/${id}/complaints`),
  studentNotifications: (id) => request(`/students/${id}/notifications`),
  studentProfile: (id) => request(`/students/${id}/profile`),
  sheet: (sheetId) => request(`/sheets/${encodeURIComponent(sheetId)}`),
  submitComplaint: (studentId, sheetId, formData) =>
    upload(`/students/${studentId}/sheets/${sheetId}/complaints`, formData),
  studentComplaint: (studentId, complaintId) => request(`/students/${studentId}/complaints/${complaintId}`),
  submitDiscrepancy: (payload) =>
    request("/discrepancies", { method: "POST", body: JSON.stringify(payload) }),
  facultyDashboard: (id) => request(`/faculty/${id}/dashboard`),
  facultySheets: (id) => request(`/faculty/${id}/sheets`),
  facultyUnassignedSheets: (id) => request(`/faculty/${id}/unassigned-sheets`),
  deleteSheets: (id, payload) => request(`/faculty/${id}/sheets/delete`, { method: "POST", body: JSON.stringify(payload) }),
  extractQuiz: (facultyId, sheetId, formData) => upload(`/faculty/${facultyId}/sheets/${sheetId}/quiz-extract`, formData),
  quiz: (facultyId, sheetId) => request(`/faculty/${facultyId}/sheets/${sheetId}/quiz`),
  evaluateQuiz: (facultyId, sheetId) => request(`/faculty/${facultyId}/sheets/${sheetId}/quiz/evaluate`, { method: "POST" }),
  reviewQuiz: (facultyId, sheetId, answers) => request(`/faculty/${facultyId}/sheets/${sheetId}/quiz`, { method: "PUT", body: JSON.stringify({ answers }) }),
  updateSheetExam: (facultyId, sheetId, examId) =>
    request(`/faculty/${facultyId}/sheets/${sheetId}/exam`, {
      method: "PATCH",
      body: JSON.stringify({ examId }),
    }),
  facultyComplaints: (id) => request(`/faculty/${id}/complaints`),
  facultyComplaint: (facultyId, complaintId) => request(`/faculty/${facultyId}/complaints/${complaintId}`),
  facultyHistory: (id) => request(`/faculty/${id}/history`),
  updateComplaintStatus: (facultyId, complaintId, status, comment = "") =>
    request(`/faculty/${facultyId}/complaints/${complaintId}`, {
      method: "PATCH",
      body: JSON.stringify({ status, comment }),
    }),
  processVideo: (facultyId, formData) => upload(`/faculty/${facultyId}/sheets/process-video`, formData),
  processImages: (facultyId, formData) => upload(`/faculty/${facultyId}/sheets/process-images`, formData),
  modifyPdf: (facultyId, formData) => upload(`/faculty/${facultyId}/sheets/modify`, formData),
  saveEvaluationPdf: (facultyId, sheetId, formData) =>
    upload(`/faculty/${facultyId}/sheets/${sheetId}/evaluation-pdf`, formData),
  resetSheetToOriginal: (facultyId, sheetId) =>
    request(`/faculty/${facultyId}/sheets/${sheetId}/reset-to-original`, { method: "POST" }),
  assignSheet: (facultyId, payload) =>
    request(`/faculty/${facultyId}/sheets/assign`, { method: "POST", body: JSON.stringify(payload) }),
  publishSheet: (sheetId) => request(`/sheets/${sheetId}/publish`, { method: "PATCH" }),
  updateDiscrepancy: (id, status) =>
    request(`/discrepancies/${id}`, { method: "PATCH", body: JSON.stringify({ status }) }),
  adminDashboard: () => request("/admin/dashboard"),
  adminStudents: () => request("/admin/students"),
  adminFaculty: () => request("/admin/faculty"),
  adminExaminations: () => request("/admin/examinations"),
  adminAnswerSheets: () => request("/admin/answer-sheets"),
};
