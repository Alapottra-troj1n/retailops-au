"use client";

import { DashboardLayout } from "@/components/layout";
import { MyTraining } from "@/components/training/my-training";

/**
 * My Training (PDF §7.3, §8): what this person has been assigned, what is
 * meant for their role, and what they have finished. Managing the library and
 * the team's progress lives on /manager/training and /owner/training.
 */
export default function EmployeeTrainingPage() {
    return (
        <DashboardLayout
            role="employee"
            pageTitle="My Training"
            pageDescription="Short videos, guides and checklists for your job"
        >
            <MyTraining />
        </DashboardLayout>
    );
}
